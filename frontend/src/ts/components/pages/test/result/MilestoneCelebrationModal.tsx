import { SPACE_TOKEN } from "@monkeytype/analysis";
import {
  createSignal,
  For,
  JSXElement,
  onCleanup,
  onMount,
  Show,
} from "solid-js";

import {
  adaptiveEngine,
  type ResultMilestoneBanner,
} from "../../../../analysis/adaptive";
import { getConfig } from "../../../../config/store";
import { getIsScreenshotting } from "../../../../states/core";
import { cn } from "../../../../utils/cn";

/** BeaverType has no sound settings: the chime is opt-in ("true"), off by default. */
export const CELEBRATION_CHIME_STORAGE_KEY = "beavertype:celebrationChime";
export const CELEBRATION_GUARD_MS = 2500;
const COUNT_UP_MS = 700;
const PARTICLE_COUNT = 20;

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isChimeEnabled(): boolean {
  try {
    return (
      window.localStorage.getItem(CELEBRATION_CHIME_STORAGE_KEY) === "true"
    );
  } catch {
    return false;
  }
}

/** Soft ascending C5 → E5 → G5 → D6 triad, synthesized: nothing to fetch. */
export function playMilestoneChime(): void {
  if (!isChimeEnabled() || typeof AudioContext === "undefined") return;
  try {
    const ctx = new AudioContext();
    const start = ctx.currentTime + 0.02;
    [523.25, 659.25, 783.99, 1174.66].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = start + i * 0.09;
      osc.type = i === 3 ? "sine" : "triangle";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12 + i * 0.04);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.3);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    // Audio is a nicety; never break the result screen.
  }
}

/** "er" → "E → R", "␣w" → "␣ → W", "ver" → "V E R". */
export function formatPatternKeys(transition: string): string {
  const keys = transition
    .split("")
    .map((c) => (c === " " || c === SPACE_TOKEN ? "␣" : c.toUpperCase()));
  return keys.join(keys.length === 2 ? " → " : " ");
}

const pct = (r: number): string => `${(r * 100).toFixed(1)}%`;

/**
 * Center-stage "Breakthrough" card shown when evaluateMilestones() fires.
 * Takes priority over the motor-insight popup (see hasPendingMilestone()).
 */
export function MilestoneCelebrationModal(props: {
  onClose?: () => void;
}): JSXElement {
  return (
    <Show
      when={!getIsScreenshotting() ? adaptiveEngine.getActiveMilestone() : null}
    >
      {(banner) => (
        <CelebrationCard
          banner={banner()}
          onClose={() => {
            adaptiveEngine.clearActiveMilestone();
            props.onClose?.();
          }}
        />
      )}
    </Show>
  );
}

function CelebrationCard(props: {
  banner: ResultMilestoneBanner;
  onClose: () => void;
}): JSXElement {
  const m = () => props.banner.milestone;
  const bankedAfter = (): number =>
    adaptiveEngine.getSpeedBankedHistory(props.banner.goalKey).totalWpmBanked;
  const bankedBefore = (): number => Math.max(0, bankedAfter() - m().wpmGain);
  const ratio = (): number =>
    m().previousCostMs > 0 ? m().currentCostMs / m().previousCostMs : 1;
  const reduced = prefersReducedMotion();

  const [guardMs, setGuardMs] = createSignal(CELEBRATION_GUARD_MS);
  const [progress, setProgress] = createSignal(reduced ? 1 : 0);
  const [pulse, setPulse] = createSignal(false);

  const handleKey = (e: KeyboardEvent): void => {
    const isDismissKey =
      e.key === "Tab" ||
      (e.key === "Enter" && getConfig.quickRestart === "enter");
    if (!isDismissKey) return;
    // Never let the restart handlers see it: Tab here belongs to the card.
    e.preventDefault();
    e.stopImmediatePropagation();
    if (guardMs() > 0 || e.repeat) {
      setPulse(true);
      setTimeout(() => setPulse(false), 150);
      return;
    }
    props.onClose();
  };

  onMount(() => {
    window.addEventListener("keydown", handleKey, { capture: true });
    const shownAt = Date.now();
    const guardTimer = setInterval(() => {
      const left = Math.max(0, CELEBRATION_GUARD_MS - (Date.now() - shownAt));
      setGuardMs(left);
      if (left === 0) clearInterval(guardTimer);
    }, 100);

    let raf = 0;
    if (!reduced && typeof requestAnimationFrame === "function") {
      const t0 = performance.now();
      const tick = (now: number): void => {
        const t = Math.min(1, (now - t0) / COUNT_UP_MS);
        setProgress(1 - (1 - t) ** 3); // ease-out cubic
        if (t < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } else {
      setProgress(1);
    }

    playMilestoneChime();

    onCleanup(() => {
      window.removeEventListener("keydown", handleKey, { capture: true });
      clearInterval(guardTimer);
      if (raf !== 0) cancelAnimationFrame(raf);
    });
  });

  const particles = Array.from({ length: PARTICLE_COUNT }, (_, i) => {
    const angle = (i / PARTICLE_COUNT) * Math.PI * 2;
    const dist = 70 + (i % 3) * 18;
    return {
      "--dx": `${Math.round(Math.cos(angle) * dist)}px`,
      "--dy": `${Math.round(Math.sin(angle) * dist)}px`,
      "animation-delay": `${(i % 4) * 25}ms`,
    };
  });

  return (
    <div
      class="fixed inset-0 z-1000 flex items-center justify-center bg-bg/80 p-4"
      data-ui-element="milestoneCelebration"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="milestoneCelebrationTitle"
        class="flex w-full max-w-md flex-col items-center gap-4 rounded-double bg-sub-alt p-6 text-center"
      >
        <div class="text-xs tracking-widest text-sub uppercase">
          Bottleneck conquered
        </div>
        <h2
          id="milestoneCelebrationTitle"
          class="text-2xl font-semibold text-text"
        >
          Breakthrough
        </h2>

        <div class="relative my-2">
          <div
            data-ui-element="milestoneKeycap"
            class="rounded border border-main/60 bg-bg px-5 py-3 font-mono text-2xl text-main shadow-[0_0_24px_var(--main-color)]"
          >
            {formatPatternKeys(m().transition)}
          </div>
          <div
            aria-hidden="true"
            class="pointer-events-none absolute top-1/2 left-1/2 motion-reduce:hidden"
          >
            <For each={particles}>
              {(style) => (
                <span
                  class="absolute -mt-1 -ml-1 h-2 w-2 animate-milestone-burst rounded-full bg-main opacity-0 will-change-transform"
                  style={style}
                ></span>
              )}
            </For>
          </div>
        </div>

        <div class="flex w-full flex-col gap-1.5 text-sm">
          <div class="font-mono text-text" data-ui-element="milestoneSpeed">
            {Math.round(m().previousCostMs)}ms &rarr;{" "}
            {Math.round(m().currentCostMs)}ms &middot;{" "}
            <span class="text-main">
              -{Math.round(m().costDropRatio * 100)}%
            </span>
          </div>
          <div class="h-1.5 w-full overflow-hidden rounded bg-bg">
            <div
              class="h-full rounded bg-main transition-[width] duration-700 ease-out motion-reduce:transition-none"
              style={{
                width: `${(1 - progress() * (1 - ratio())) * 100}%`,
              }}
            ></div>
          </div>
          <Show
            when={
              m().previousErrorRate !== undefined &&
              m().currentErrorRate !== undefined
            }
          >
            <div
              class="font-mono text-xs text-sub"
              data-ui-element="milestoneErrors"
            >
              errors {pct(m().previousErrorRate ?? 0)} &rarr;{" "}
              {pct(m().currentErrorRate ?? 0)}
            </div>
          </Show>
        </div>

        <div class="flex flex-col items-center gap-0.5">
          <div
            class="font-mono text-3xl font-semibold text-main"
            data-ui-element="milestoneWpmGain"
          >
            +{(m().wpmGain * progress()).toFixed(2)} WPM
          </div>
          <div class="text-xs text-sub" data-ui-element="milestoneBanked">
            Speed Banked +
            {(bankedBefore() + m().wpmGain * progress()).toFixed(2)} WPM
            unlocked
          </div>
        </div>

        <button
          type="button"
          tabIndex={-1}
          class={cn(
            "mt-2 cursor-pointer rounded bg-main px-6 py-2 text-bg transition-transform hover:brightness-110",
            pulse() && "scale-95",
          )}
          onClick={() => props.onClose()}
        >
          {guardMs() > 0
            ? `Continue in ${(guardMs() / 1000).toFixed(1)}s`
            : "Continue [Tab]"}
        </button>
      </div>
    </div>
  );
}
