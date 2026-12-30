import type { BottleneckItem, OverallDiagnostics } from "../types";
import { DEFAULT_ADAPTIVE_POLICY, type AdaptivePolicyConfig } from "./policy";

/** Bottlenecks need this many raw samples (and non-low confidence) to become a baseline. */
export const MILESTONE_MIN_BASELINE_RAW_N = 10;
const MS_PER_CHAR_TO_WPM = 12_000;

/** Per-transition snapshot the milestone detector compares against. */
export type MilestoneBaseline = Record<
  string,
  {
    effectiveCostMs: number;
    estimatedWpmGain: number;
    rawN: number;
    capturedAt: number;
    /** Draft 3+; absent on older entries. */
    errorRate?: number;
    /** Draft 3+; absent on older entries. */
    freqShare?: number;
  }
>;

export type Milestone = {
  transition: string;
  previousCostMs: number;
  currentCostMs: number;
  /** Fractional effectiveCostMs drop, e.g. 0.12 = 12% faster. */
  costDropRatio: number;
  /** Realized goal-WPM worth of freqShare * (previousCostMs - currentCostMs) at the current speed. */
  wpmGain: number;
  /** ms since the baseline entry was captured. */
  sinceMs: number;
  /** Baseline errorRate (absent for pre-Draft-3 baselines). */
  previousErrorRate?: number;
  currentErrorRate?: number;
};

const isEarned = (b: { confidence?: string; rawN: number }): boolean =>
  b.confidence !== "low" && b.rawN >= MILESTONE_MIN_BASELINE_RAW_N;

/** Goal-WPM worth of saving `savedMsPerChar` at the user's current trimmedWpm. */
export function realizedWpmGain(
  diagnostics: Pick<OverallDiagnostics, "trimmedWpm">,
  savedMsPerChar: number,
): number {
  const wpm = diagnostics.trimmedWpm;
  if (wpm === null || wpm <= 0 || savedMsPerChar <= 0) return 0;
  const avgMs = MS_PER_CHAR_TO_WPM / wpm;
  return MS_PER_CHAR_TO_WPM / Math.max(1, avgMs - savedMsPerChar) - wpm;
}

/**
 * Fires at most one quiet milestone: a transition whose effectiveCostMs fell
 * >= minCostDropRatio, realizing >= minGoalWpmGain (freqShare * Δcost, immune
 * to ceiling drift), measured >= minCrossSessionMs after an EARNED baseline
 * (non-low confidence, rawN >= 10), while the session cap allows. The
 * celebrated entry advances; unseen or unearned transitions are (re)snapshotted
 * only once they are earned themselves.
 */
export function evaluateMilestones(
  diagnostics: OverallDiagnostics,
  baseline: MilestoneBaseline,
  now: number,
  sessionMilestonesShown: number,
  policy: AdaptivePolicyConfig = DEFAULT_ADAPTIVE_POLICY,
): { milestone: Milestone | null; nextBaseline: MilestoneBaseline } {
  const nextBaseline: MilestoneBaseline = { ...baseline };
  const snapshot = (b: BottleneckItem): void => {
    nextBaseline[b.transition] = {
      effectiveCostMs: b.effectiveCostMs,
      estimatedWpmGain: b.estimatedWpmGain,
      rawN: b.rawN,
      capturedAt: now,
      errorRate: b.errorRate,
      freqShare: b.frequencyShare,
    };
  };

  let best: { milestone: Milestone; item: BottleneckItem } | null = null;
  for (const b of diagnostics.bottlenecks) {
    if (!isEarned(b)) continue;
    const entry = baseline[b.transition];
    // pre-Draft-3 entries may hold rawN < 10 noise: replace, never compare
    if (entry === undefined || entry.rawN < MILESTONE_MIN_BASELINE_RAW_N) {
      snapshot(b);
      continue;
    }
    if (now - entry.capturedAt < policy.minCrossSessionMs) continue;
    if (entry.effectiveCostMs <= 0) continue;
    const costDropRatio =
      (entry.effectiveCostMs - b.effectiveCostMs) / entry.effectiveCostMs;
    if (costDropRatio < policy.minCostDropRatio) continue;
    const wpmGain = realizedWpmGain(
      diagnostics,
      b.frequencyShare * (entry.effectiveCostMs - b.effectiveCostMs),
    );
    if (wpmGain < policy.minGoalWpmGain) continue;
    if (best === null || wpmGain > best.milestone.wpmGain) {
      const milestone: Milestone = {
        transition: b.transition,
        previousCostMs: entry.effectiveCostMs,
        currentCostMs: b.effectiveCostMs,
        costDropRatio,
        wpmGain,
        sinceMs: now - entry.capturedAt,
        currentErrorRate: b.errorRate,
      };
      if (entry.errorRate !== undefined) {
        milestone.previousErrorRate = entry.errorRate;
      }
      best = { item: b, milestone };
    }
  }

  if (
    best === null ||
    sessionMilestonesShown >= policy.maxMilestonesPerSession
  ) {
    return { milestone: null, nextBaseline };
  }
  snapshot(best.item);
  return { milestone: best.milestone, nextBaseline };
}
