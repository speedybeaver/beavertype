import { Link } from "@tanstack/solid-router";
import { JSXElement, Show } from "solid-js";

import { adaptiveEngine } from "../../../../analysis/adaptive";
import { getIsScreenshotting } from "../../../../states/core";
import { Fa } from "../../../common/Fa";

function formatSinceLabel(sinceMs: number): string {
  const hours = Math.round(sinceMs / (60 * 60 * 1000));
  if (hours >= 48) {
    const days = Math.round(hours / 24);
    return `over ${days}d`;
  }
  return `over ${Math.max(1, hours)}h`;
}

/**
 * Quiet, non-intrusive cross-session milestone pill shown on the result screen
 * only when Track A's evaluateMilestones() fires a genuine improvement.
 * All interactive elements use tabIndex={-1} so Tab restart flow stays untouched.
 */
export function ResultMilestoneCallout(): JSXElement {
  return (
    <Show
      when={!getIsScreenshotting() ? adaptiveEngine.getActiveMilestone() : null}
    >
      {(banner) => {
        const m = () => banner().milestone;
        const dropPct = (): number => Math.round(m().costDropRatio * 100);
        return (
          <div
            role="status"
            data-ui-element="resultMilestoneCallout"
            class="mx-auto mb-4 flex max-w-2xl flex-wrap items-center justify-between gap-2 rounded bg-sub-alt px-3.5 py-2 text-xs text-sub"
          >
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-main">
                <Fa icon="fa-chart-line" fixedWidth />
              </span>
              <span class="font-medium text-text">Milestone</span>
              <span class="rounded bg-bg px-1.5 py-0.5 font-mono text-main">
                {m().transition}
              </span>
              <span>
                {m().previousCostMs.toFixed(1)} ms &rarr;{" "}
                {m().currentCostMs.toFixed(1)} ms (
                <span class="text-main">-{dropPct()}%</span>)
              </span>
              <span class="text-main">+{m().wpmGain.toFixed(1)} goal WPM</span>
              <span class="text-sub">{formatSinceLabel(m().sinceMs)}</span>
            </div>

            <div class="flex items-center gap-2">
              <Link
                to="/analysis"
                tabIndex={-1}
                class="text-sub underline decoration-sub/40 underline-offset-2 transition-colors hover:text-text"
              >
                Analysis
              </Link>
              <button
                type="button"
                tabIndex={-1}
                aria-label="Dismiss milestone"
                class="cursor-pointer rounded p-1 text-sub transition-colors hover:text-text"
                onClick={() => adaptiveEngine.clearActiveMilestone()}
              >
                <Fa icon="fa-times" fixedWidth />
              </button>
            </div>
          </div>
        );
      }}
    </Show>
  );
}
