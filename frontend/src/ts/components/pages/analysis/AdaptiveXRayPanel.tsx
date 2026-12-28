import type {
  AdaptiveKind,
  AdaptiveTarget,
  BottleneckItem,
  ConfidenceLevel,
  GoldilocksReason,
  OverallDiagnostics,
  RawLogV1_1,
} from "@monkeytype/analysis";

import {
  createMemo,
  createSignal,
  For,
  JSXElement,
  onMount,
  Show,
} from "solid-js";

import {
  ADAPTIVE_XRAY_OPEN_STORAGE_KEY,
  adaptiveEngine,
  type AdaptiveRunSample,
  type TargetDiagnosticSnapshot,
} from "../../../analysis/adaptive";
import {
  isInsightPauseEnabled,
  setInsightPauseEnabled,
} from "../../../analysis/insight";
import { getConfig } from "../../../config/store";
import { cn } from "../../../utils/cn";
import * as Misc from "../../../utils/misc";
import { Fa } from "../../common/Fa";

type AdaptiveXRayPanelProps = {
  diagnostics: OverallDiagnostics;
  latestLog: RawLogV1_1 | null;
};

type LastRunView = {
  kind: AdaptiveKind | "free";
  aborted: boolean;
  p: number | null;
  policyVersion: string | null;
  targets: readonly string[];
  targetDiagnostics: Record<string, TargetDiagnosticSnapshot>;
};

function readInitialXRayOpen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return (
      window.localStorage?.getItem(ADAPTIVE_XRAY_OPEN_STORAGE_KEY) === "true"
    );
  } catch {
    return false;
  }
}

function writeXRayOpen(open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(
      ADAPTIVE_XRAY_OPEN_STORAGE_KEY,
      open ? "true" : "false",
    );
  } catch {
    // Ignore storage errors.
  }
}

function confidenceBadgeClass(level: ConfidenceLevel): string {
  switch (level) {
    case "high":
      return "bg-main/15 text-main";
    case "medium":
      return "bg-text/10 text-text";
    case "low":
      return "bg-sub/20 text-sub";
    default:
      return "bg-sub/20 text-sub";
  }
}

function formatGoalKeyReadable(goalKey: string | null): string {
  if (goalKey === null || goalKey === "") return "—";
  const parts = goalKey.split("|").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const [goalId, mode, mode2, language] = parts;
  const spec = [mode, mode2, language].filter(Boolean).join(" ");
  return goalId !== undefined && goalId !== "" ? `${spec} (${goalId})` : spec;
}

const GOLDILOCKS_REASON_LABEL: Record<GoldilocksReason, string> = {
  abort_streak: "high abort streak",
  low_accuracy: "accuracy below 96%",
  abort_delta: "aborts above probe baseline",
};

function currentTestContext() {
  return {
    mode: getConfig.mode,
    mode2: Misc.getMode2(getConfig, null),
    language: getConfig.language,
    punctuation: getConfig.punctuation,
    numbers: getConfig.numbers,
    layout: getConfig.layout,
  };
}

export type ProbeAdaptiveTrend = {
  probe: { wpms: number[]; avgWpm: number | null; abortPct: number | null };
  adaptive: { wpms: number[]; avgWpm: number | null; abortPct: number | null };
  /** Completed runs (oldest -> newest) of both kinds, for the shared x-axis. */
  points: { kind: "probe" | "adaptive"; wpm: number }[];
};

export function computeProbeAdaptiveTrend(
  runs: readonly AdaptiveRunSample[],
): ProbeAdaptiveTrend {
  const side = (kind: "probe" | "adaptive") => {
    const all = runs.filter((r) => r.kind === kind);
    const wpms = all.flatMap((r) =>
      !r.aborted && r.wpm !== undefined ? [r.wpm] : [],
    );
    return {
      wpms,
      avgWpm:
        wpms.length > 0 ? wpms.reduce((a, b) => a + b, 0) / wpms.length : null,
      abortPct:
        all.length > 0
          ? (all.filter((r) => r.aborted).length / all.length) * 100
          : null,
    };
  };
  const points = runs.flatMap((r) =>
    r.kind !== "free" && !r.aborted && r.wpm !== undefined
      ? [{ kind: r.kind, wpm: r.wpm }]
      : [],
  );
  return { probe: side("probe"), adaptive: side("adaptive"), points };
}

const fmt = (v: number | null, suffix = ""): string =>
  v === null ? "—" : `${v.toFixed(1)}${suffix}`;

function ProbeAdaptiveTrendView(props: {
  runs: readonly AdaptiveRunSample[];
}): JSXElement {
  const trend = createMemo(() => computeProbeAdaptiveTrend(props.runs));
  const W = 240;
  const H = 48;
  const path = (kind: "probe" | "adaptive"): string => {
    const pts = trend().points;
    const wpms = pts.map((p) => p.wpm);
    const min = Math.min(...wpms);
    const span = Math.max(1, Math.max(...wpms) - min);
    const step = pts.length > 1 ? W / (pts.length - 1) : 0;
    return pts
      .flatMap((p, i) =>
        p.kind === kind
          ? [
              `${(i * step).toFixed(1)},${(H - 4 - ((p.wpm - min) / span) * (H - 8)).toFixed(1)}`,
            ]
          : [],
      )
      .join(" ");
  };

  return (
    <div
      data-ui-element="probeAdaptiveTrend"
      class="flex flex-col gap-2 rounded bg-bg p-3.5 text-xs"
    >
      <div class="flex items-center gap-1.5 font-medium text-text">
        <Fa icon="fa-chart-line" fixedWidth />
        <span>Retained speed: probe vs adaptive</span>
      </div>
      <Show
        when={trend().probe.wpms.length >= 2}
        fallback={
          <p class="text-sub">
            Need at least 2 completed probe runs for this goal to compare
            unbiased retained speed ({trend().probe.wpms.length}/2 so far).
          </p>
        }
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="Probe and adaptive WPM over recent completed runs"
          class="h-12 w-full overflow-visible"
        >
          <polyline
            points={path("adaptive")}
            fill="none"
            class="stroke-main stroke-2 [stroke-linejoin:round] [vector-effect:non-scaling-stroke]"
          ></polyline>
          <polyline
            points={path("probe")}
            fill="none"
            class="stroke-text stroke-2 [stroke-dasharray:4_3] [stroke-linejoin:round] [vector-effect:non-scaling-stroke]"
          ></polyline>
        </svg>
        <div class="grid grid-cols-[auto_1fr_1fr] gap-x-3 gap-y-0.5 font-mono">
          <span></span>
          <span class="text-sub">
            <span class="text-text">- - </span>Probe
          </span>
          <span class="text-sub">
            <span class="text-main">— </span>Adaptive
          </span>
          <span class="text-sub">avg WPM</span>
          <span class="text-text">{fmt(trend().probe.avgWpm)}</span>
          <span class="text-text">{fmt(trend().adaptive.avgWpm)}</span>
          <span class="text-sub">abort %</span>
          <span class="text-text">{fmt(trend().probe.abortPct, "%")}</span>
          <span class="text-text">{fmt(trend().adaptive.abortPct, "%")}</span>
        </div>
      </Show>
    </div>
  );
}

export function AdaptiveXRayPanel(props: AdaptiveXRayPanelProps): JSXElement {
  const [xrayOpen, setXrayOpen] = createSignal<boolean>(readInitialXRayOpen());

  const enabled = (): boolean => adaptiveEngine.isEnabled();
  const coldStart = () => adaptiveEngine.getColdStartProgress();
  const goldilocks = () => adaptiveEngine.getGoldilocksStatus();

  onMount(() => {
    void adaptiveEngine.focusGoalForContext(currentTestContext());
  });
  const sessionState = () => adaptiveEngine.getSessionState();
  const activeLock = () => sessionState().lock;

  const bottlenecksByTransition = createMemo<Map<string, BottleneckItem>>(
    () =>
      new Map(
        props.diagnostics.bottlenecks.map((item) => [item.transition, item]),
      ),
  );

  const lastRunView = createMemo<LastRunView | null>(() => {
    const mem = adaptiveEngine.getLastRun();
    if (mem !== null) {
      return {
        kind: mem.kind,
        aborted: mem.aborted,
        p: mem.p,
        policyVersion: mem.policyVersion,
        targets: mem.targets.map((t) => t.transition),
        targetDiagnostics: mem.targetDiagnostics,
      };
    }

    const log = props.latestLog;
    if (log === null) return null;
    if (log.adaptive !== undefined) {
      return {
        kind: log.adaptive.kind,
        aborted: log.aborted,
        p: log.adaptive.p,
        policyVersion: log.adaptive.policyVersion,
        targets: log.adaptive.targets ?? [],
        targetDiagnostics: {},
      };
    }
    return {
      kind: "free",
      aborted: log.aborted,
      p: null,
      policyVersion: null,
      targets: [],
      targetDiagnostics: {},
    };
  });

  const handleToggleEnabled = (): void => {
    const next = !enabled();
    adaptiveEngine.setEnabled(next);
    if (next) {
      void adaptiveEngine.refreshDiagnosticsForContext(currentTestContext());
    }
  };

  const handleToggleXRay = (): void => {
    const next = !xrayOpen();
    setXrayOpen(next);
    writeXRayOpen(next);
  };

  const resolveReason = (
    transition: string,
    snapshotMap: Record<string, TargetDiagnosticSnapshot>,
  ): {
    effectiveCostMs: number;
    estimatedWpmGain: number;
    confidence: ConfidenceLevel;
  } | null => {
    const live = bottlenecksByTransition().get(transition);
    if (live !== undefined) {
      return {
        effectiveCostMs: live.effectiveCostMs,
        estimatedWpmGain: live.estimatedWpmGain,
        confidence: live.confidence,
      };
    }
    const snap = snapshotMap[transition];
    if (snap !== undefined) {
      return {
        effectiveCostMs: snap.effectiveCostMs,
        estimatedWpmGain: snap.estimatedWpmGain,
        confidence: snap.confidence,
      };
    }
    return null;
  };

  const statusPillLabel = (): string => {
    if (!enabled()) return "OFF · Free mode";
    const lock = activeLock();
    if (lock === null) return "ON · Ready";
    return `ON · ${lock.kind} (p=${lock.p.toFixed(2)})`;
  };

  return (
    <section
      data-ui-element="adaptiveXRayPanel"
      class="flex flex-col gap-3 rounded bg-sub-alt p-4"
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2.5 text-sm">
          <span class="text-main">
            <Fa icon="fa-sliders-h" fixedWidth />
          </span>
          <span class="font-medium text-text">Adaptive Engine</span>
          <span
            class={cn(
              "rounded px-2 py-0.5 font-mono text-[0.7rem]",
              enabled() ? "bg-main/15 text-main" : "bg-bg text-sub",
            )}
          >
            {statusPillLabel()}
          </span>
          <span class="text-xs text-sub">
            Stealth word selection for standard words &amp; time tests (legacy /
            experimental, default off)
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={enabled()}
            aria-label="Toggle adaptive word selection"
            class={cn(
              "inline-flex cursor-pointer items-center gap-2 rounded px-3 py-1.5 text-xs transition-colors",
              enabled() ? "bg-main text-bg" : "bg-bg text-sub hover:text-text",
            )}
            onClick={handleToggleEnabled}
          >
            <span>{enabled() ? "Adaptive: ON" : "Adaptive: OFF"}</span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={adaptiveEngine.isRevealTargetOnResult()}
            aria-label="Reveal target and flaw rank on result screen"
            class={cn(
              "inline-flex cursor-pointer items-center gap-2 rounded px-3 py-1.5 text-xs transition-colors",
              adaptiveEngine.isRevealTargetOnResult()
                ? "bg-main/15 text-main"
                : "bg-bg text-sub hover:text-text",
            )}
            onClick={() =>
              adaptiveEngine.setRevealTargetOnResult(
                !adaptiveEngine.isRevealTargetOnResult(),
              )
            }
          >
            <Fa icon="fa-eye" fixedWidth />
            <span>Reveal target on result</span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={isInsightPauseEnabled()}
            aria-label="3s insight pause"
            data-ui-element="insightPauseToggle"
            class={cn(
              "inline-flex cursor-pointer items-center gap-2 rounded px-3 py-1.5 text-xs transition-colors",
              isInsightPauseEnabled()
                ? "bg-main/15 text-main"
                : "bg-bg text-sub hover:text-text",
            )}
            onClick={() => setInsightPauseEnabled(!isInsightPauseEnabled())}
          >
            <Fa icon="fa-hourglass-half" fixedWidth />
            <span>3s insight pause</span>
          </button>

          <button
            type="button"
            aria-expanded={xrayOpen()}
            class={cn(
              "inline-flex cursor-pointer items-center gap-1.5 rounded bg-bg px-3 py-1.5 text-xs transition-colors",
              xrayOpen() ? "text-main" : "text-sub hover:text-text",
            )}
            onClick={handleToggleXRay}
          >
            <Fa icon="fa-x-ray" fixedWidth />
            <span>{xrayOpen() ? "Hide X-Ray" : "Show X-Ray"}</span>
          </button>
        </div>
      </div>

      <p data-ui-element="insightPauseCaption" class="text-xs text-sub">
        Pause Tab for 3s on rare high-signal motor insights
      </p>

      <Show when={enabled()}>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <Show
            when={coldStart().completedCount < coldStart().requiredCount}
            fallback={
              <span
                data-ui-element="goldilocksStatus"
                class={cn(
                  "rounded bg-bg px-2 py-0.5 font-mono",
                  goldilocks().backoffActive ? "text-text" : "text-sub",
                )}
              >
                <Show
                  when={goldilocks().reason}
                  fallback={`p = ${goldilocks().effectiveP.toFixed(2)}`}
                >
                  {(reason) =>
                    `Easing pressure (p = ${goldilocks().effectiveP.toFixed(2)} · ${GOLDILOCKS_REASON_LABEL[reason()]})`
                  }
                </Show>
              </span>
            }
          >
            <span
              data-ui-element="coldStartBadge"
              class="rounded bg-bg px-2 py-0.5 text-sub"
            >
              Calibrating motor profile:{" "}
              {Math.min(coldStart().completedCount, coldStart().requiredCount)}/
              {coldStart().requiredCount} completed runs
            </span>
          </Show>
          <Show when={(activeLock()?.targets.length ?? 0) > 0}>
            <span class="text-sub">targets</span>
            <For each={activeLock()?.targets ?? []}>
              {(target) => (
                <span class="rounded bg-bg px-1.5 py-0.5 font-mono whitespace-pre text-main">
                  {target.transition}
                </span>
              )}
            </For>
          </Show>
        </div>
      </Show>

      <ProbeAdaptiveTrendView runs={adaptiveEngine.getRecentRuns()} />

      <Show when={xrayOpen()}>
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          {/* Current Session Lock */}
          <div class="flex flex-col gap-2.5 rounded bg-bg p-3.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 font-medium text-text">
                <Fa
                  icon={activeLock() !== null ? "fa-lock" : "fa-unlock"}
                  fixedWidth
                />
                <span>Current Session Lock</span>
              </div>
              <Show when={activeLock()}>
                {(lock) => (
                  <span class="font-mono text-[0.7rem] text-sub">
                    policy {lock().policyVersion}
                  </span>
                )}
              </Show>
            </div>

            <Show
              when={enabled()}
              fallback={
                <p class="text-sub">
                  Adaptive engine is currently off. Standard Monkeytype uniform
                  word generation runs untouched and{" "}
                  <span class="font-mono">adaptive</span> metadata is omitted.
                </p>
              }
            >
              <Show
                when={activeLock()}
                fallback={
                  <p class="text-sub">
                    No active session lock. The next eligible{" "}
                    <span class="font-mono">words</span> or{" "}
                    <span class="font-mono">time</span> test will roll a fresh{" "}
                    <span class="font-mono">adaptive</span> or{" "}
                    <span class="font-mono">probe</span> lock.
                  </p>
                }
              >
                {(lock) => (
                  <div class="flex flex-col gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                      <span
                        class={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[0.7rem] uppercase",
                          lock().kind === "adaptive"
                            ? "bg-main/15 text-main"
                            : "bg-sub-alt text-text",
                        )}
                      >
                        {lock().kind}
                      </span>
                      <span class="font-mono text-text">
                        p = {lock().p.toFixed(2)}
                      </span>
                      <span class="text-sub">
                        goal: {formatGoalKeyReadable(sessionState().goalKey)}
                      </span>
                    </div>

                    <Show
                      when={lock().targets.length > 0}
                      fallback={
                        <span class="text-sub">
                          No targeted transitions (uniform probe lock).
                        </span>
                      }
                    >
                      <div class="flex flex-col gap-1">
                        <span class="text-sub">Locked targets:</span>
                        <div class="flex flex-wrap gap-1.5">
                          <For each={lock().targets}>
                            {(target: AdaptiveTarget) => (
                              <span class="inline-flex items-center gap-1.5 rounded bg-sub-alt px-2 py-0.5 font-mono">
                                <span class="text-main">
                                  {target.transition}
                                </span>
                                <span class="text-[0.65rem] text-sub">
                                  w={target.weight.toFixed(2)}
                                </span>
                              </span>
                            )}
                          </For>
                        </div>
                      </div>
                    </Show>

                    <span class="text-[0.7rem] text-sub">
                      Sticky across Tab restarts (fresh words, same lock).
                      Unlocks on completion or after 30m idle.
                    </span>
                  </div>
                )}
              </Show>
            </Show>
          </div>

          {/* Last Test Adaptive Breakdown */}
          <div class="flex flex-col gap-2.5 rounded bg-bg p-3.5 text-xs">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 font-medium text-text">
                <Fa icon="fa-bolt" fixedWidth />
                <span>Last Test Adaptive Breakdown</span>
              </div>
              <Show when={lastRunView()?.policyVersion}>
                {(version) => (
                  <span class="font-mono text-[0.7rem] text-sub">
                    policy {version()}
                  </span>
                )}
              </Show>
            </div>

            <Show
              when={lastRunView()}
              fallback={
                <p class="text-sub">
                  No tests recorded yet in this view. Finish or restart a test
                  to inspect its adaptive breakdown.
                </p>
              }
            >
              {(run) => (
                <div class="flex flex-col gap-2">
                  <div class="flex flex-wrap items-center gap-2">
                    <span
                      class={cn(
                        "rounded px-1.5 py-0.5 font-mono text-[0.7rem] uppercase",
                        run().kind === "adaptive"
                          ? "bg-main/15 text-main"
                          : run().kind === "probe"
                            ? "bg-sub-alt text-text"
                            : "bg-sub/20 text-sub",
                      )}
                    >
                      {run().kind}
                    </span>
                    <span
                      class={cn(
                        "rounded px-1.5 py-0.5 text-[0.65rem] uppercase",
                        run().aborted
                          ? "bg-error/15 text-error"
                          : "bg-main/15 text-main",
                      )}
                    >
                      {run().aborted ? "aborted" : "completed"}
                    </span>
                    <Show when={run().p !== null}>
                      <span class="font-mono text-text">
                        p = {(run().p ?? 0).toFixed(2)}
                      </span>
                    </Show>
                  </div>

                  <Show when={run().kind === "free"}>
                    <p class="text-sub">
                      Ran standard Monkeytype uniform word generation (adaptive
                      engine off or non-eligible mode).
                    </p>
                  </Show>

                  <Show when={run().kind === "probe"}>
                    <p class="text-sub">
                      Silent uniform probe (<span class="font-mono">p = 0</span>
                      ) — unbiased baseline measurement (cold start &lt; 5
                      completed tests, 20% probe cadence, or insufficient
                      candidate word pool).
                    </p>
                  </Show>

                  <Show
                    when={run().kind === "adaptive" && run().targets.length > 0}
                  >
                    <div class="flex flex-col gap-1.5">
                      <span class="text-sub">
                        Targeted transitions &amp; why:
                      </span>
                      <For each={run().targets}>
                        {(transition) => {
                          const reason = () =>
                            resolveReason(transition, run().targetDiagnostics);
                          return (
                            <div class="flex flex-wrap items-center justify-between gap-2 rounded bg-sub-alt px-2.5 py-1.5">
                              <span class="font-mono font-semibold text-main">
                                {transition}
                              </span>
                              <Show
                                when={reason()}
                                fallback={
                                  <span class="text-sub">
                                    selected from goal diagnostics
                                  </span>
                                }
                              >
                                {(info) => (
                                  <div class="flex flex-wrap items-center gap-2 font-mono">
                                    <span class="text-main">
                                      +{info().estimatedWpmGain.toFixed(2)} WPM
                                    </span>
                                    <span class="text-text">
                                      {info().effectiveCostMs.toFixed(1)} ms
                                      cost
                                    </span>
                                    <span
                                      class={cn(
                                        "rounded px-1.5 py-0.5 font-sans text-[0.65rem] uppercase",
                                        confidenceBadgeClass(info().confidence),
                                      )}
                                    >
                                      {info().confidence}
                                    </span>
                                  </div>
                                )}
                              </Show>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                </div>
              )}
            </Show>
          </div>
        </div>
      </Show>
    </section>
  );
}
