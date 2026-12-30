import { For, JSXElement, Show } from "solid-js";

import {
  CLEAN_LOCK_HITS,
  dismissMasteredChip,
  getCleanDots,
  getCleanLockPayoff,
  getMasteredChip,
  getRibbonText,
  getTrainPhase,
  isTestMode,
  isTrainMode,
} from "../../../../analysis/trainSession";
import { cn } from "../../../../utils/cn";

/**
 * Quiet 1-line status ribbon above the typing canvas:
 * - Train / cold_check: "Warm-up & check-in · 1/2" (blinded, non-revealing)
 * - Train / clean_lock: focus label + live green dots (● ● ○ ○ ○)
 * - Train / blend: payoff banner + "Focus: <x> · Blend 1/2"
 * - Test: only shows a quiet non-blocking chip if a skill proved Mastered
 */
export function TrainRibbon(): JSXElement {
  const dots = () => {
    const recorded = getCleanDots();
    return Array.from(
      { length: CLEAN_LOCK_HITS },
      (_, i) => recorded[i] ?? null,
    );
  };

  return (
    <div class="mx-auto mb-2 flex min-h-5 flex-col items-center gap-1 text-xs">
      <Show when={isTrainMode() && getRibbonText()}>
        {(text) => (
          <div
            data-ui-element="trainRibbon"
            class="flex items-center gap-2 text-sub"
          >
            <span>{text()}</span>
            <Show when={getTrainPhase() === "clean_lock"}>
              <span
                class="flex items-center gap-1"
                data-ui-element="cleanLockDots"
                aria-label="Clean lock progress"
              >
                <For each={dots()}>
                  {(dot) => (
                    <span
                      data-dot-state={dot ?? "empty"}
                      class={cn(
                        "inline-block h-2 w-2 rounded-full",
                        dot === "hit" && "bg-main",
                        dot === "miss" && "bg-sub/40",
                        dot === null && "border border-sub/40 bg-transparent",
                      )}
                    ></span>
                  )}
                </For>
              </span>
            </Show>
          </div>
        )}
      </Show>

      <Show when={isTrainMode() && getCleanLockPayoff()}>
        {(payoff) => (
          <div
            data-ui-element="cleanLockPayoff"
            class="rounded bg-sub-alt px-2.5 py-0.5 font-mono text-[11px] text-main"
          >
            {payoff().label}
          </div>
        )}
      </Show>

      <Show when={isTestMode() && getMasteredChip()}>
        {(chip) => (
          <button
            type="button"
            data-ui-element="testMasteredChip"
            class="flex items-center gap-1.5 rounded-full border border-main/50 bg-sub-alt px-3 py-0.5 text-[11px] text-main hover:bg-main/10"
            onClick={() => dismissMasteredChip()}
          >
            <span>Mastered {chip().feature}</span>
            <Show when={chip().netWpmDelta > 0}>
              <span class="font-mono text-sub">
                +{chip().netWpmDelta.toFixed(2)} WPM
              </span>
            </Show>
          </button>
        )}
      </Show>
    </div>
  );
}
