import type {
  BiomechanicalClass,
  BottleneckItem,
  CollapsedTransitionStats,
  ConfidenceLevel,
  PrimaryCause,
} from "@monkeytype/analysis";

import { createMemo, createSignal, For, JSXElement, Show } from "solid-js";

import { cn } from "../../../utils/cn";
import { Button } from "../../common/Button";

type BottleneckScopeFilter = "all" | "intra" | "boundary";

export type BottlenecksTableProps = {
  bottlenecks: BottleneckItem[];
  collapsedTransitions: Record<string, CollapsedTransitionStats>;
  usingGoalWordlist: boolean;
  hasAnyLogsOverall: boolean;
  isGoalFiltered: boolean;
  onShowAllLogs: () => void;
  onReplayFeature?: (feature: string) => void;
  replayingFeature?: string | null;
};

function formatBioClass(bio: BiomechanicalClass): string {
  switch (bio) {
    case "hand-alt":
      return "IND";
    case "same-hand-roll":
      return "SHR";
    case "same-finger":
      return "SFB";
    case "word-boundary":
      return "BND";
    case "other":
      return "OTH";
    default:
      return "OTH";
  }
}

export function formatPrimaryCause(cause: PrimaryCause | undefined): string {
  switch (cause) {
    case "hop":
      return "Same-finger hop";
    case "rollover_race":
      return "Rollover race";
    case "upstream_drag":
      return "Upstream drag";
    case "boundary_race":
      return "Word-boundary race";
    case "skip":
      return "Light tap / skip";
    case "hesitation":
    default:
      return "Hesitation";
  }
}

function primaryCauseBadgeClass(cause: PrimaryCause | undefined): string {
  switch (cause) {
    case "hop":
    case "rollover_race":
    case "upstream_drag":
    case "boundary_race":
    case "skip":
      return "bg-error/15 text-error";
    case "hesitation":
    default:
      return "bg-bg text-sub";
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

export function BottlenecksTable(props: BottlenecksTableProps): JSXElement {
  const [filter, setFilter] = createSignal<BottleneckScopeFilter>("all");

  const filteredItems = createMemo(() => {
    const mode = filter();
    return props.bottlenecks.filter((item) => {
      if (mode === "intra") return !item.isWordBoundary;
      if (mode === "boundary") return item.isWordBoundary;
      return true;
    });
  });

  const counts = createMemo(() => {
    let intra = 0;
    let boundary = 0;
    for (const item of props.bottlenecks) {
      if (item.isWordBoundary) boundary += 1;
      else intra += 1;
    }
    return { all: props.bottlenecks.length, intra, boundary };
  });

  return (
    <section class="flex flex-col gap-3 rounded bg-sub-alt p-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <h2 class="text-base font-semibold text-text">Top Bottlenecks</h2>
          <span class="text-xs text-sub">
            Tier 1 self-ceiling attribution (10th-percentile class benchmark ·{" "}
            {props.usingGoalWordlist
              ? "goal wordlist weighted"
              : "empirical frequency weighted"}
            )
          </span>
        </div>

        <div class="flex items-center gap-1 rounded bg-bg p-1 text-xs">
          <For
            each={
              [
                ["all", `All (${counts().all})`],
                ["intra", `Intra-word (${counts().intra})`],
                ["boundary", `Word-boundary (${counts().boundary})`],
              ] as const
            }
          >
            {([key, label]) => (
              <button
                type="button"
                class={cn(
                  "cursor-pointer rounded px-2.5 py-1 transition-colors",
                  filter() === key
                    ? "bg-main text-bg"
                    : "text-sub hover:text-text",
                )}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            )}
          </For>
        </div>
      </div>

      <Show
        when={filteredItems().length > 0}
        fallback={
          <div class="flex flex-col items-center gap-2 rounded bg-bg px-4 py-8 text-center text-sm text-sub">
            <Show
              when={props.isGoalFiltered && props.hasAnyLogsOverall}
              fallback={
                <span>
                  No transition diagnostics yet. Complete or abort (&ge;3 keys)
                  a typing test to populate local diagnostics.
                </span>
              }
            >
              <span>No local logs tagged with this goal yet.</span>
              <Button
                variant="button"
                class="mt-1 px-3 py-1.5 text-xs"
                text="View all logs"
                onClick={props.onShowAllLogs}
              />
            </Show>
          </div>
        }
      >
        <div class="overflow-x-auto">
          <table class="w-full border-collapse text-left text-xs">
            <thead>
              <tr class="border-b border-bg text-sub">
                <th class="px-2 py-2 font-medium">Transition</th>
                <th class="px-2 py-2 font-medium">Cause</th>
                <th class="px-2 py-2 font-medium">Class</th>
                <th class="px-2 py-2 text-right font-medium">
                  Mean IKI vs Ceiling
                </th>
                <th class="px-2 py-2 text-right font-medium">Rollover</th>
                <th class="px-2 py-2 text-right font-medium">
                  Errors &amp; Recovery
                </th>
                <th class="px-2 py-2 text-right font-medium">Est. WPM Gain</th>
                <th class="px-2 py-2 text-right font-medium">Samples</th>
                <th class="px-2 py-2 text-right font-medium">Replay</th>
              </tr>
            </thead>
            <tbody>
              <For each={filteredItems()}>
                {(item) => {
                  const collapsed = (): CollapsedTransitionStats | undefined =>
                    props.collapsedTransitions[item.transition];
                  const isChunk = (): boolean => item.featureKind === "chunk";
                  const omitCount = (): number =>
                    Math.round(collapsed()?.nOmit ?? 0);
                  const transCount = (): number =>
                    Math.round(collapsed()?.nTrans ?? 0);
                  const rawErrs = (): number => collapsed()?.rawErrs ?? 0;
                  const isReplaying = (): boolean =>
                    props.replayingFeature === item.transition;

                  return (
                    <tr class="border-b border-bg/60 transition-colors hover:bg-bg/50">
                      <td class="px-2 py-2 font-mono text-sm font-semibold whitespace-nowrap text-text">
                        <div class="flex items-center gap-1.5">
                          <span class="rounded bg-bg px-2 py-0.5">
                            {item.transition}
                          </span>
                          <Show when={isChunk()}>
                            <span
                              data-feature-kind="chunk"
                              class="rounded bg-main/15 px-1.5 py-0.5 font-sans text-[0.65rem] font-medium text-main"
                            >
                              chunk
                            </span>
                          </Show>
                        </div>
                      </td>
                      <td class="px-2 py-2 whitespace-nowrap">
                        <span
                          data-primary-cause={item.primaryCause ?? "hesitation"}
                          class={cn(
                            "rounded px-1.5 py-0.5 text-[0.7rem] font-medium",
                            primaryCauseBadgeClass(item.primaryCause),
                          )}
                        >
                          {formatPrimaryCause(item.primaryCause)}
                        </span>
                      </td>
                      <td class="px-2 py-2 whitespace-nowrap">
                        <div class="flex items-center gap-1.5">
                          <span
                            class={cn(
                              "rounded px-1.5 py-0.5 font-mono text-[0.7rem] font-medium",
                              item.biomechanicalClass === "same-finger"
                                ? "bg-error/15 text-error"
                                : item.biomechanicalClass === "word-boundary"
                                  ? "bg-sub/20 text-text"
                                  : "bg-bg text-text",
                            )}
                          >
                            {formatBioClass(item.biomechanicalClass)}
                          </span>
                          <span class="text-[0.65rem] text-sub">
                            {item.classificationSource === "empirical"
                              ? "emp"
                              : item.classificationSource === "geometry"
                                ? "geo"
                                : "fb"}
                          </span>
                        </div>
                      </td>
                      <td class="px-2 py-2 text-right font-mono whitespace-nowrap">
                        <div class="text-text">
                          {item.meanIkiMs.toFixed(1)}{" "}
                          <span class="text-sub">
                            / {item.ceilingMs.toFixed(1)} ms
                          </span>
                        </div>
                        <div class="text-[0.65rem] text-sub">
                          <Show
                            when={isChunk()}
                            fallback={<>slack +{item.slackMs.toFixed(1)} ms</>}
                          >
                            super-add +
                            {(item.superAdditiveMs ?? item.slackMs).toFixed(1)}{" "}
                            ms
                          </Show>
                        </div>
                      </td>
                      <td class="px-2 py-2 text-right font-mono whitespace-nowrap">
                        <div class="text-text">
                          {item.rolloverRatio !== null
                            ? `${(item.rolloverRatio * 100).toFixed(0)}%`
                            : "—"}
                        </div>
                        <div class="text-[0.65rem] text-sub">
                          {item.meanFlightMs !== null
                            ? `flt ${item.meanFlightMs.toFixed(1)} ms`
                            : isChunk()
                              ? "3-char chunk"
                              : "no hold"}
                        </div>
                      </td>
                      <td class="px-2 py-2 text-right font-mono whitespace-nowrap">
                        <div
                          class={cn(
                            item.errorRate > 0 ? "text-error" : "text-sub",
                          )}
                        >
                          {(item.errorRate * 100).toFixed(1)}%
                          <Show when={!isChunk()}> ({rawErrs()})</Show>
                        </div>
                        <div class="text-[0.65rem] text-sub">
                          <Show
                            when={!isChunk()}
                            fallback={
                              <Show
                                when={
                                  item.unrecoveredErrs !== undefined &&
                                  item.unrecoveredErrs > 0
                                }
                                fallback="super-additive pace"
                              >
                                {Math.round(item.unrecoveredErrs ?? 0)} unrec
                              </Show>
                            }
                          >
                            {omitCount()} omit · {transCount()} trans
                            <Show when={item.meanRecoveryMs > 0}>
                              {" "}
                              · {Math.round(item.meanRecoveryMs)} ms rec
                            </Show>
                          </Show>
                        </div>
                      </td>
                      <td class="px-2 py-2 text-right font-mono whitespace-nowrap">
                        <div class="font-semibold text-main">
                          +{item.estimatedWpmGain.toFixed(2)} WPM
                        </div>
                        <div class="text-[0.65rem] text-sub">
                          [{item.wpmGainLow.toFixed(2)} –{" "}
                          {item.wpmGainHigh.toFixed(2)}]
                        </div>
                      </td>
                      <td class="px-2 py-2 text-right whitespace-nowrap">
                        <div class="flex items-center justify-end gap-1.5">
                          <span class="font-mono text-text">{item.rawN}</span>
                          <span
                            class={cn(
                              "rounded px-1.5 py-0.5 text-[0.65rem] uppercase",
                              confidenceBadgeClass(item.confidence),
                            )}
                          >
                            {item.confidence}
                          </span>
                        </div>
                      </td>
                      <td class="px-2 py-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isReplaying()}
                          aria-label={`0.3x replay for ${item.transition}`}
                          class={cn(
                            "cursor-pointer rounded bg-bg px-2 py-1 font-mono text-[0.7rem] text-main transition-colors hover:bg-main hover:text-bg",
                            isReplaying() && "pointer-events-none opacity-50",
                          )}
                          onClick={() =>
                            props.onReplayFeature?.(item.transition)
                          }
                        >
                          {isReplaying() ? "Loading…" : "▶ 0.3x Replay"}
                        </button>
                      </td>
                    </tr>
                  );
                }}
              </For>
            </tbody>
          </table>
        </div>
      </Show>
    </section>
  );
}
