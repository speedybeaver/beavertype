import {
  FINGER_GRAPH_MIN_SAMPLES,
  type CodePairBucketStats,
  type DirectionalCollision,
  type EmpiricalFingerGraph,
  type FingerCollision,
} from "@monkeytype/analysis";
import { createMemo, createSignal, For, JSXElement, Show } from "solid-js";

import { Button } from "../../common/Button";
import { Fa } from "../../common/Fa";
import {
  AnsiKeyboardSvg,
  featureFromCodes,
  formatKeycapLabel,
  type KeyboardEdgeOverlay,
} from "./AnsiKeyboardSvg";

const HIGH_COST_COLLISION_WPM_TAX = 0.3;
const MAX_HIGHLIGHTED_COLLISIONS = 3;

export function hasEnoughFingerGraphSamples(
  codePairs: Readonly<Record<string, CodePairBucketStats>>,
): boolean {
  for (const [key, pair] of Object.entries(codePairs)) {
    const [from, to] = key.split("->");
    if (
      from !== to &&
      pair.rolloverN >= FINGER_GRAPH_MIN_SAMPLES &&
      pair.flightN >= FINGER_GRAPH_MIN_SAMPLES
    ) {
      return true;
    }
  }
  return false;
}

export function formatDirectionalCollisionInsight(
  dc: DirectionalCollision,
  keyLabels: Readonly<Record<string, string>>,
): string {
  const fwdFrom = formatKeycapLabel(dc.fromCode, keyLabels);
  const fwdTo = formatKeycapLabel(dc.toCode, keyLabels);
  const revPct = Math.round(dc.reverseRolloverRatio * 100);
  const fwdPct = Math.round(dc.forwardRolloverRatio * 100);
  return `You roll ${fwdTo} → ${fwdFrom} ${revPct}% of the time, but ${fwdFrom} → ${fwdTo} collides (${fwdPct}%)`;
}

export type EmpiricalHandMapProps = {
  graph: EmpiricalFingerGraph;
  keyLabels: Readonly<Record<string, string>>;
  hasEnoughData: boolean;
  defaultOpen?: boolean;
  onReplayPair?: (feature: string) => void;
};

export function EmpiricalHandMap(props: EmpiricalHandMapProps): JSXElement {
  const [open, setOpen] = createSignal<boolean>(props.defaultOpen ?? false);

  const highCostCollisions = createMemo<FingerCollision[]>(() =>
    props.graph.collisions
      .filter((c) => c.estimatedWpmTax >= HIGH_COST_COLLISION_WPM_TAX)
      .slice(0, MAX_HIGHLIGHTED_COLLISIONS),
  );

  const collisionEdgeOverlays = createMemo<KeyboardEdgeOverlay[]>(() =>
    highCostCollisions().map((c) => ({
      fromCode: c.fromCode,
      toCode: c.toCode,
      label: `+${c.estimatedWpmTax.toFixed(1)} WPM`,
    })),
  );

  const summaryBadge = createMemo<string>(() => {
    if (!props.hasEnoughData) return "Needs ≥5 samples/pair";
    const cliqueCount = props.graph.cliques.length;
    const colCount = highCostCollisions().length;
    if (cliqueCount === 0 && colCount === 0) {
      return "No high-cost collisions yet";
    }
    const parts: string[] = [];
    if (cliqueCount > 0) {
      parts.push(`${cliqueCount} ${cliqueCount === 1 ? "clique" : "cliques"}`);
    }
    if (colCount > 0) {
      parts.push(`${colCount} high-cost ${colCount === 1 ? "hop" : "hops"}`);
    }
    return parts.join(" · ");
  });

  return (
    <section
      data-ui-element="empiricalHandMap"
      class="flex flex-col gap-3 rounded bg-sub-alt p-4"
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-col gap-0.5">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-main">
              <Fa icon="fa-keyboard" fixedWidth />
            </span>
            <h2 class="text-base font-semibold text-text">
              Empirical Hand Map
            </h2>
            <span class="rounded bg-bg px-2 py-0.5 font-mono text-[0.7rem] text-sub">
              {summaryBadge()}
            </span>
          </div>
          <span class="text-xs text-sub">
            Inferred purely from your rollover timing — never assumed from
            textbook QWERTY fingering.
          </span>
        </div>

        <Button
          variant="button"
          class="bg-bg px-2.5 py-1 text-xs"
          fa={{
            icon: open() ? "fa-chevron-up" : "fa-chevron-down",
            fixedWidth: true,
          }}
          text={open() ? "Hide Map" : "Show Map"}
          onClick={() => setOpen((prev) => !prev)}
        />
      </div>

      <Show when={open()}>
        <Show
          when={props.hasEnoughData}
          fallback={
            <div
              data-ui-element="empiricalHandMapEmpty"
              class="flex flex-col items-center gap-1 rounded bg-bg px-4 py-6 text-center text-xs text-sub"
            >
              <span class="font-medium text-text">
                Not enough rollover samples yet
              </span>
              <span>
                Type a few more tests until at least one key pair has{" "}
                {FINGER_GRAPH_MIN_SAMPLES}+ clean hold-duration samples to infer
                your empirical hand map.
              </span>
            </div>
          }
        >
          <div class="flex flex-col gap-4">
            <div class="rounded bg-bg p-3">
              <AnsiKeyboardSvg
                keyLabels={props.keyLabels}
                keyToClique={props.graph.keyToClique}
                cliques={props.graph.cliques}
                edges={collisionEdgeOverlays()}
                ariaLabel="Empirical hand map inferred from rollover timing"
              />
            </div>

            <Show when={highCostCollisions().length > 0}>
              <div class="flex flex-col gap-2">
                <div class="text-xs font-medium text-text">
                  Top High-Cost Collisions (&ge;
                  {HIGH_COST_COLLISION_WPM_TAX.toFixed(1)} WPM tax)
                </div>
                <div class="flex flex-wrap gap-2">
                  <For each={highCostCollisions()}>
                    {(col) => {
                      const fromLbl = (): string =>
                        formatKeycapLabel(col.fromCode, props.keyLabels);
                      const toLbl = (): string =>
                        formatKeycapLabel(col.toCode, props.keyLabels);
                      const feature = (): string =>
                        featureFromCodes(
                          col.fromCode,
                          col.toCode,
                          props.keyLabels,
                        );
                      return (
                        <div class="flex items-center gap-2 rounded bg-bg px-2.5 py-1.5 text-xs">
                          <span class="font-mono font-semibold text-error">
                            {fromLbl()} &rarr; {toLbl()}
                          </span>
                          <span class="font-mono text-main">
                            +{col.estimatedWpmTax.toFixed(2)} WPM
                          </span>
                          <span class="font-mono text-[0.7rem] text-sub">
                            +{col.meanFlightMs.toFixed(0)}ms ·{" "}
                            {Math.round(col.rolloverRatio * 100)}% roll (n=
                            {col.rolloverN})
                          </span>
                          <Show when={props.onReplayPair !== undefined}>
                            <button
                              type="button"
                              class="cursor-pointer rounded bg-sub-alt px-1.5 py-0.5 font-mono text-[0.65rem] text-main transition-colors hover:bg-main hover:text-bg"
                              onClick={() => props.onReplayPair?.(feature())}
                            >
                              &#9654; 0.3x
                            </button>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>
            </Show>

            <Show when={props.graph.directionalCollisions.length > 0}>
              <div
                data-ui-element="directionalCollisions"
                class="flex flex-col gap-1.5 rounded bg-bg p-3 text-xs"
              >
                <div class="font-medium text-text">
                  Directional Collision Insights
                </div>
                <ul class="flex flex-col gap-1 text-sub">
                  <For each={props.graph.directionalCollisions}>
                    {(dc) => (
                      <li class="flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {formatDirectionalCollisionInsight(
                            dc,
                            props.keyLabels,
                          )}
                        </span>
                        <span class="font-mono text-[0.7rem] text-sub">
                          +{dc.forwardFlightMs.toFixed(0)}ms hop
                          <Show when={dc.estimatedWpmTax > 0}>
                            {" "}
                            · +{dc.estimatedWpmTax.toFixed(2)} WPM
                          </Show>
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </div>
            </Show>

            <Show
              when={props.graph.cliques.length > 0}
              fallback={
                <Show
                  when={
                    highCostCollisions().length === 0 &&
                    props.graph.directionalCollisions.length === 0
                  }
                >
                  <div class="rounded bg-bg px-3 py-2 text-xs text-sub">
                    No same-finger collisions detected across your measured key
                    pairs yet. Keys remain neutral until empirical collision
                    evidence appears.
                  </div>
                </Show>
              }
            >
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="text-sub">Observed finger groups:</span>
                <For each={props.graph.cliques}>
                  {(clique, idx) => (
                    <span class="inline-flex items-center gap-1.5 rounded bg-bg px-2 py-0.5 font-mono text-[0.7rem] text-text">
                      <span class="text-main">#{idx() + 1}</span>
                      <span>
                        {clique.codes
                          .map((c) => formatKeycapLabel(c, props.keyLabels))
                          .join(" · ")}
                      </span>
                      <span class="text-sub">
                        (+{clique.meanFlightMs.toFixed(0)}ms)
                      </span>
                    </span>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </Show>
    </section>
  );
}
