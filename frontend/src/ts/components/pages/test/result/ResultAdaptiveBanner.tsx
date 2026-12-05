import { For, JSXElement, Show } from "solid-js";

import { adaptiveEngine } from "../../../../analysis/adaptive";
import { getIsScreenshotting } from "../../../../states/core";
import { Fa } from "../../../common/Fa";

/**
 * Quiet result-screen line: a dismissible CNS-fatigue micro-break nudge, and
 * (opt-in via Control Center) the finished test's target & flaw-rank pill.
 * Never a modal; buttons use tabIndex={-1} so Tab restart stays untouched.
 */
export function ResultAdaptiveBanner(): JSXElement {
  const showNudge = (): boolean =>
    adaptiveEngine.getCnsFatigueStatus().fatigued &&
    !adaptiveEngine.isCnsNudgeDismissed();
  const summary = () =>
    adaptiveEngine.isRevealTargetOnResult()
      ? adaptiveEngine.getLastTestTargetSummary()
      : null;

  return (
    <Show when={!getIsScreenshotting()}>
      <Show when={showNudge()}>
        <div
          role="status"
          data-ui-element="resultCnsNudge"
          class="mx-auto mb-4 flex max-w-2xl items-center justify-between gap-2 rounded bg-sub-alt px-3.5 py-2 text-xs text-sub"
        >
          <span>
            <span class="text-main">
              <Fa icon="fa-coffee" fixedWidth />
            </span>{" "}
            Motor tilt detected (rising errors + aborts) — a 60s break usually
            restores peak speed
          </span>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Dismiss break nudge"
            class="cursor-pointer rounded p-1 text-sub transition-colors hover:text-text"
            onClick={() => adaptiveEngine.dismissCnsNudge()}
          >
            <Fa icon="fa-times" fixedWidth />
          </button>
        </div>
      </Show>
      <Show when={summary()}>
        {(s) => (
          <div
            data-ui-element="resultTargetPill"
            class="mx-auto mb-4 flex max-w-2xl flex-wrap items-center gap-1.5 rounded bg-sub-alt px-3.5 py-2 font-mono text-xs text-sub"
          >
            <Show
              when={s().kind === "adaptive"}
              fallback={<span>Silent probe (unbiased baseline)</span>}
            >
              <span>Adaptive (p={s().p.toFixed(2)}):</span>
              <For each={s().targets}>
                {(t, i) => (
                  <span>
                    <span class="whitespace-pre text-main">{t.transition}</span>
                    {t.rank !== null ? ` (#${t.rank})` : ""}
                    {i() < s().targets.length - 1 ? "," : ""}
                  </span>
                )}
              </For>
            </Show>
          </div>
        )}
      </Show>
    </Show>
  );
}
