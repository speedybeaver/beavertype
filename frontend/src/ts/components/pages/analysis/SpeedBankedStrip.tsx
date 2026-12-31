import { SPACE_TOKEN } from "@monkeytype/analysis";
import { For, JSXElement, Show } from "solid-js";

import { adaptiveEngine } from "../../../analysis/adaptive";
import { Fa } from "../../common/Fa";

/** "er" → "E → R", "␣w" → "␣ → W", "ver" → "V E R". */
function formatPatternKeys(transition: string): string {
  const keys = transition
    .split("")
    .map((c) => (c === " " || c === SPACE_TOKEN ? "␣" : c.toUpperCase()));
  return keys.join(keys.length === 2 ? " → " : " ");
}

const pct = (r: number): string => `${(r * 100).toFixed(1)}%`;

/** Cumulative WPM banked from celebrated milestones. goalKey null = all goals. */
export function SpeedBankedStrip(props: {
  goalKey: string | null;
}): JSXElement {
  const banked = () => adaptiveEngine.getSpeedBankedHistory(props.goalKey);

  return (
    <section
      data-ui-element="speedBankedStrip"
      class="flex flex-col gap-2 rounded bg-sub-alt p-3.5"
    >
      <div class="flex items-center gap-2">
        <span class="text-main">
          <Fa icon="fa-trophy" fixedWidth />
        </span>
        <span class="font-mono text-lg font-semibold text-main">
          +{banked().totalWpmBanked.toFixed(2)} WPM
        </span>
        <span class="text-xs text-sub">Speed Banked</span>
      </div>
      <Show
        when={banked().history.length > 0}
        fallback={
          <p class="text-xs text-sub">
            Conquer your first bottleneck (+0.25 WPM across sessions) to start
            banking speed
          </p>
        }
      >
        <ul class="flex gap-2 overflow-x-auto pb-1">
          <For each={banked().history}>
            {(entry) => (
              <li class="flex shrink-0 items-center gap-2 rounded bg-bg px-2.5 py-1.5 text-xs text-sub">
                <span class="rounded border border-main/50 px-1.5 py-0.5 font-mono text-main">
                  {formatPatternKeys(entry.transition)}
                </span>
                <span class="font-mono">
                  {Math.round(entry.previousCostMs)}&rarr;
                  {Math.round(entry.currentCostMs)}ms
                </span>
                <Show
                  when={
                    entry.previousErrorRate !== undefined &&
                    entry.currentErrorRate !== undefined
                  }
                >
                  <span class="font-mono">
                    err {pct(entry.previousErrorRate ?? 0)}&rarr;
                    {pct(entry.currentErrorRate ?? 0)}
                  </span>
                </Show>
                <span class="font-mono text-main">
                  +{entry.wpmGain.toFixed(2)}
                </span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
