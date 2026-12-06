import {
  ANSI_KEY_GEOMETRY,
  attribute,
  buildEmpiricalFingerGraph,
  collapseWindowedStats,
  DEFAULT_CUTSCENE_MAX_LOGS,
  extractCutsceneClip,
  resolveKeyLabels,
  SPACE_TOKEN,
  type CutsceneClip,
  type EmpiricalFingerGraph,
  type FingerCollision,
} from "@monkeytype/analysis";
import { Link } from "@tanstack/solid-router";
import {
  createEffect,
  createResource,
  createSignal,
  JSXElement,
  Show,
} from "solid-js";

import { adaptiveEngine } from "../../../../analysis/adaptive";
import {
  analysisStorage,
  getAnalysisStorageRevision,
} from "../../../../analysis/storage";
import { getIsScreenshotting } from "../../../../states/core";
import { Fa } from "../../../common/Fa";
import { featureFromCodes } from "../../analysis/AnsiKeyboardSvg";

export const COLLISION_CALLOUT_SEEN_STORAGE_KEY =
  "beavertype:collisionCalloutSeen:v1";

const COLLISION_CALLOUT_MIN_WPM_TAX = 0.5;

let sessionCollisionSurfaced = false;

export function resetCollisionCalloutForTesting(): void {
  sessionCollisionSurfaced = false;
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.removeItem(COLLISION_CALLOUT_SEEN_STORAGE_KEY);
    } catch {
      // Ignore storage errors in tests.
    }
  }
}

function readSeenCollisionIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage?.getItem(
      COLLISION_CALLOUT_SEEN_STORAGE_KEY,
    );
    if (raw === null || raw === undefined || raw === "") return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((item): item is string => typeof item === "string"),
    );
  } catch {
    return new Set();
  }
}

function markCollisionIdSeen(collisionId: string): void {
  if (typeof window === "undefined") return;
  try {
    const seen = readSeenCollisionIds();
    seen.add(collisionId);
    window.localStorage?.setItem(
      COLLISION_CALLOUT_SEEN_STORAGE_KEY,
      JSON.stringify(Array.from(seen)),
    );
  } catch {
    // Ignore storage errors.
  }
}

function formatCollisionChar(
  code: string,
  keyLabels: Readonly<Record<string, string>>,
): string {
  const raw = keyLabels[code] ?? ANSI_KEY_GEOMETRY[code]?.defaultLabel ?? code;
  if (raw === " " || raw === SPACE_TOKEN || code === "Space") return "␣";
  return raw.toLowerCase();
}

function formatSinceLabel(sinceMs: number): string {
  const hours = Math.round(sinceMs / (60 * 60 * 1000));
  if (hours >= 48) {
    const days = Math.round(hours / 24);
    return `over ${days}d`;
  }
  return `over ${Math.max(1, hours)}h`;
}

export type CollisionReplayPayload = {
  clip: CutsceneClip;
  keyLabels: Record<string, string>;
  graph: EmpiricalFingerGraph;
};

type CollisionCalloutCandidate = {
  id: string;
  collision: FingerCollision;
  fromLabel: string;
  toLabel: string;
  feature: string;
  keyLabels: Record<string, string>;
  graph: EmpiricalFingerGraph;
};

export type ResultMilestoneCalloutProps = {
  onReplayCollision?: (payload: CollisionReplayPayload) => void;
};

/**
 * Quiet, non-intrusive cross-session milestone pill shown on the result screen
 * when evaluateMilestones() fires a genuine improvement, or (if no milestone
 * fired and none has surfaced this session) a rare high-confidence same-finger
 * collision discovery callout with a lazy 0.3x replay link.
 * All interactive elements use tabIndex={-1} so Tab restart flow stays untouched.
 */
export function ResultMilestoneCallout(
  props: ResultMilestoneCalloutProps,
): JSXElement {
  const [milestoneSeenOnMount, setMilestoneSeenOnMount] = createSignal(false);
  const [activeCollision, setActiveCollision] =
    createSignal<CollisionCalloutCandidate | null>(null);
  const [loadingReplay, setLoadingReplay] = createSignal(false);

  const activeMilestone = () => adaptiveEngine.getActiveMilestone();

  createEffect(() => {
    if (activeMilestone() !== null) {
      setMilestoneSeenOnMount(true);
      setActiveCollision(null);
    }
  });

  const [collisionCandidate] = createResource<
    CollisionCalloutCandidate | null,
    { rev: number; blocked: boolean }
  >(
    () => ({
      rev: getAnalysisStorageRevision(),
      blocked: milestoneSeenOnMount() || activeMilestone() !== null,
    }),
    async ({ blocked }) => {
      if (sessionCollisionSurfaced || blocked) {
        return null;
      }
      const stats = await analysisStorage.getCachedStats(null);
      const collapsed = collapseWindowedStats(stats);
      const diagnostics = attribute(stats);
      const graph = buildEmpiricalFingerGraph(collapsed.codePairs, {
        diagnostics,
      });
      const seen = readSeenCollisionIds();

      const match = graph.collisions.find(
        (c) =>
          c.confidence === "high" &&
          c.estimatedWpmTax >= COLLISION_CALLOUT_MIN_WPM_TAX &&
          !seen.has(`${c.fromCode}->${c.toCode}`),
      );
      if (match === undefined) return null;

      const keyLabels = resolveKeyLabels(stats);
      return {
        id: `${match.fromCode}->${match.toCode}`,
        collision: match,
        fromLabel: formatCollisionChar(match.fromCode, keyLabels),
        toLabel: formatCollisionChar(match.toCode, keyLabels),
        feature: featureFromCodes(match.fromCode, match.toCode, keyLabels),
        keyLabels,
        graph,
      };
    },
  );

  createEffect(() => {
    const candidate = collisionCandidate();
    if (
      candidate === undefined ||
      candidate === null ||
      activeCollision() !== null ||
      sessionCollisionSurfaced ||
      milestoneSeenOnMount() ||
      activeMilestone() !== null
    ) {
      return;
    }
    sessionCollisionSurfaced = true;
    markCollisionIdSeen(candidate.id);
    setActiveCollision(candidate);
  });

  const handleWatchReplay = async (
    candidate: CollisionCalloutCandidate,
  ): Promise<void> => {
    setLoadingReplay(true);
    try {
      const { logs } = await analysisStorage.listLogs({
        offset: 0,
        limit: DEFAULT_CUTSCENE_MAX_LOGS,
      });
      const clip = extractCutsceneClip(
        logs,
        candidate.feature,
        candidate.graph,
        {
          maxLogsToScan: DEFAULT_CUTSCENE_MAX_LOGS,
        },
      );
      if (clip === null) return;
      const payload: CollisionReplayPayload = {
        clip,
        keyLabels: candidate.keyLabels,
        graph: candidate.graph,
      };
      props.onReplayCollision?.(payload);
    } finally {
      setLoadingReplay(false);
    }
  };

  return (
    <Show
      when={!getIsScreenshotting() ? activeMilestone() : null}
      fallback={
        <Show when={!getIsScreenshotting() ? activeCollision() : null}>
          {(col) => (
            <div
              role="status"
              data-ui-element="resultCollisionCallout"
              class="mx-auto mb-4 flex max-w-2xl flex-wrap items-center justify-between gap-2 rounded bg-sub-alt px-3.5 py-2 text-xs text-sub"
            >
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-error">
                  <Fa icon="fa-keyboard" fixedWidth />
                </span>
                <span>
                  Same-finger hop on{" "}
                  <span class="rounded bg-bg px-1.5 py-0.5 font-mono text-text">
                    {col().fromLabel}&rarr;{col().toLabel}
                  </span>{" "}
                  (
                  <span class="font-mono text-main">
                    +{col().collision.estimatedWpmTax.toFixed(1)} WPM upside
                  </span>
                  )
                </span>
                <span class="text-sub">&middot;</span>
                <button
                  type="button"
                  tabIndex={-1}
                  disabled={loadingReplay()}
                  class="cursor-pointer text-main underline decoration-main/40 underline-offset-2 transition-colors hover:text-text"
                  onClick={() => void handleWatchReplay(col())}
                >
                  {loadingReplay() ? "Loading replay…" : "Watch 0.3x replay →"}
                </button>
              </div>

              <button
                type="button"
                tabIndex={-1}
                aria-label="Dismiss collision callout"
                class="cursor-pointer rounded p-1 text-sub transition-colors hover:text-text"
                onClick={() => setActiveCollision(null)}
              >
                <Fa icon="fa-times" fixedWidth />
              </button>
            </div>
          )}
        </Show>
      }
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
