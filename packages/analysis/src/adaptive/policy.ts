/** Every tunable knob of the adaptive engine (Draft 2: calibrated on Track 2.0's 237 real logs). */
export type AdaptivePolicyConfig = {
  policyVersion: string;
  /** Per-word roll probability on "adaptive" runs (keep <= 0.45). */
  adaptiveWordProbability: number;
  /** Share of post-cold-start runs that are silent uniform "probe" runs. */
  probeCadence: number;
  /** Fewer completed tests than this for the goal = "probe". */
  coldStartCompletedTests: number;
  minTargets: number;
  maxTargets: number;
  /** Selection weight bonus (in goal-WPM units) for low-confidence, under-sampled transitions. */
  sparsePairExplorationWeight: number;
  /** Wordlists with at least this many words use minPoolSizeLarge. */
  largeWordlistThreshold: number;
  minPoolSizeLarge: number;
  minPoolSizeSmall: number;
  /** Recent words excluded from adaptive and uniform picks when possible. */
  antiRepeatWindow: number;
  sessionIdleMs: number;
  minCrossSessionMs: number;
  minCostDropRatio: number;
  minGoalWpmGain: number;
  maxMilestonesPerSession: number;
  /** Max 3-char chunk targets blended into a bundle (within min/maxTargets). */
  maxChunkTargets: number;
  /** Goldilocks: per-kind rolling window (last N "adaptive" vs last N "probe" runs). */
  goldilocksWindowRuns: number;
  /** Probe runs required before the abort-delta check can fire. */
  goldilocksMinProbeRuns: number;
  /** Completed adaptive runs required before the accuracy check can fire. */
  goldilocksMinAdaptiveCompletedRuns: number;
  goldilocksMinAccuracy: number;
  /** Max adaptive abort rate above the user's own probe abort rate. */
  goldilocksMaxAbortDelta: number;
  /** Consecutive adaptive aborts that force a fresh adaptive lock at goldilocksBackoffP. */
  goldilocksMaxAbortStreak: number;
  goldilocksBackoffP: number;
  /** CNS fatigue: session runs required before evaluating. */
  cnsFatigueMinSessionRuns: number;
  /** CNS fatigue: early-baseline vs latest window size. */
  cnsFatigueWindowRuns: number;
  /** CNS fatigue: absolute charErr rise that fires on its own. */
  cnsFatigueCharErrDelta: number;
  /** CNS fatigue: latest completion-rate floor (fires only if also below the early baseline). */
  cnsFatigueAbortFloor: number;
  /** CNS fatigue: IKI slowdown ratio; fires ONLY with a >= +0.02 charErr rise. */
  cnsFatigueSlowdownRatio: number;
};

export const DEFAULT_ADAPTIVE_POLICY: Readonly<AdaptivePolicyConfig> =
  Object.freeze({
    policyVersion: "d2.0",
    adaptiveWordProbability: 0.35,
    probeCadence: 0.2,
    coldStartCompletedTests: 5,
    minTargets: 2,
    maxTargets: 4,
    sparsePairExplorationWeight: 0.1,
    largeWordlistThreshold: 500,
    minPoolSizeLarge: 8,
    minPoolSizeSmall: 4,
    antiRepeatWindow: 18,
    sessionIdleMs: 30 * 60 * 1000,
    minCrossSessionMs: 6 * 60 * 60 * 1000,
    minCostDropRatio: 0.1,
    minGoalWpmGain: 0.5,
    maxMilestonesPerSession: 1,
    maxChunkTargets: 2,
    goldilocksWindowRuns: 15,
    goldilocksMinProbeRuns: 5,
    goldilocksMinAdaptiveCompletedRuns: 5,
    goldilocksMinAccuracy: 0.96,
    goldilocksMaxAbortDelta: 0.15,
    goldilocksMaxAbortStreak: 10,
    goldilocksBackoffP: 0.2,
    cnsFatigueMinSessionRuns: 20,
    cnsFatigueWindowRuns: 15,
    cnsFatigueCharErrDelta: 0.03,
    cnsFatigueAbortFloor: 0.88,
    cnsFatigueSlowdownRatio: 1.15,
  });

/** A selected target transition with its relative pick weight. */
export type AdaptiveTarget = { transition: string; weight: number };

export type Rng = () => number;
