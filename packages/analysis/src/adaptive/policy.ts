/** Every tunable knob of the adaptive engine (Draft 3: recalibrated on Draft 2's 1,063 live logs). */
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
  /** Small-wordlist pool floor for confident bottlenecks with errorRate >= highErrorPoolRate ("ul" -> could/would/should). */
  minPoolSizeSmallHighError: number;
  highErrorPoolRate: number;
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
  /** CNS fatigue: the session's own early baseline (first N runs). */
  cnsFatigueBaselineRuns: number;
  /** CNS fatigue: latest window size compared against the early baseline. */
  cnsFatigueWindowRuns: number;
  /** CNS fatigue: required charErr rise vs the early baseline (necessary, never sufficient). */
  cnsFatigueCharErrDelta: number;
  /** CNS fatigue: latest charErr floor (necessary, never sufficient). */
  cnsFatigueMinCharErr: number;
  /** CNS fatigue: abort-rate rise vs the early baseline that (with errors) fires. */
  cnsFatigueAbortDelta: number;
  /** CNS fatigue: median IKI slowdown ratio that (with errors) fires. */
  cnsFatigueSlowdownRatio: number;
  /** Target efficacy: targeted runs before a target can be judged. */
  efficacyMinTargetedRuns: number;
  /** Target efficacy: latest/baseline cost ratio that counts as a regression. */
  efficacyCostWorsenRatio: number;
  /** Target efficacy: errorRate rise that counts as a regression. */
  efficacyErrorRateRise: number;
  /** Target efficacy: targeted runs after which a stagnant target cools down. */
  efficacyStagnantTargetedRuns: number;
  /** Target efficacy: latest/baseline cost ratio still counted as stagnant (< 2% better). */
  efficacyStagnantCostRatio: number;
  efficacyCooldownMs: number;
  /** Motor insight: min ms between popups. */
  insightCooldownMs: number;
  insightMaxPerSession: number;
  /** Motor insight: a dismissed feature stays muted this long. */
  insightDismissTtlMs: number;
  /** Motor insight: errors/aborts on one word/feature this session before it fires. */
  insightRepeatErrorMin: number;
  insightMinDirectionalTax: number;
  insightMinCollisionTax: number;
};

export const DEFAULT_ADAPTIVE_POLICY: Readonly<AdaptivePolicyConfig> =
  Object.freeze({
    policyVersion: "d3.0",
    adaptiveWordProbability: 0.35,
    probeCadence: 0.2,
    coldStartCompletedTests: 5,
    minTargets: 2,
    maxTargets: 4,
    sparsePairExplorationWeight: 0.1,
    largeWordlistThreshold: 500,
    minPoolSizeLarge: 8,
    minPoolSizeSmall: 4,
    minPoolSizeSmallHighError: 3,
    highErrorPoolRate: 0.15,
    antiRepeatWindow: 18,
    sessionIdleMs: 30 * 60 * 1000,
    minCrossSessionMs: 6 * 60 * 60 * 1000,
    minCostDropRatio: 0.12,
    minGoalWpmGain: 0.25,
    maxMilestonesPerSession: 1,
    maxChunkTargets: 2,
    goldilocksWindowRuns: 15,
    goldilocksMinProbeRuns: 5,
    goldilocksMinAdaptiveCompletedRuns: 5,
    goldilocksMinAccuracy: 0.96,
    goldilocksMaxAbortDelta: 0.15,
    goldilocksMaxAbortStreak: 10,
    goldilocksBackoffP: 0.2,
    cnsFatigueMinSessionRuns: 25,
    cnsFatigueBaselineRuns: 10,
    cnsFatigueWindowRuns: 15,
    cnsFatigueCharErrDelta: 0.04,
    cnsFatigueMinCharErr: 0.1,
    cnsFatigueAbortDelta: 0.15,
    cnsFatigueSlowdownRatio: 1.15,
    efficacyMinTargetedRuns: 15,
    efficacyCostWorsenRatio: 1.05,
    efficacyErrorRateRise: 0.04,
    efficacyStagnantTargetedRuns: 40,
    efficacyStagnantCostRatio: 0.98,
    efficacyCooldownMs: 24 * 60 * 60 * 1000,
    insightCooldownMs: 15 * 60 * 1000,
    insightMaxPerSession: 2,
    insightDismissTtlMs: 30 * 24 * 60 * 60 * 1000,
    insightRepeatErrorMin: 3,
    insightMinDirectionalTax: 0.3,
    insightMinCollisionTax: 0.5,
  });

/** A selected target transition with its relative pick weight. */
export type AdaptiveTarget = { transition: string; weight: number };

export type Rng = () => number;
