import type { AdaptiveKind } from "../types";
import { DEFAULT_ADAPTIVE_POLICY, type AdaptivePolicyConfig } from "./policy";

/** One finished (completed or aborted) run, oldest -> newest in every list below. */
export type AdaptiveRunRecord = {
  kind: AdaptiveKind;
  aborted: boolean;
  /** Final accuracy in [0, 1] (charErr = 1 - accuracy); null/absent when unknown. */
  accuracy?: number | null;
  /** Mean inter-key interval (ms); null/absent when unknown. */
  meanIkiMs?: number | null;
};

export type GoldilocksReason = "abort_streak" | "low_accuracy" | "abort_delta";

export type GoldilocksResult = {
  effectiveP: number;
  backoffActive: boolean;
  reason: GoldilocksReason | null;
  /** Trailing consecutive aborted "adaptive" runs. */
  abortStreak: number;
};

export type CnsFatigueReason =
  | "abort_rate"
  | "abort_streak"
  | "slowdown_with_errors";

export type CnsFatigueResult = {
  fatigued: boolean;
  reason: CnsFatigueReason | null;
};

/** Consecutive session aborts that (with degraded errors) count as fatigue. */
export const CNS_FATIGUE_ABORT_STREAK = 12;
/** Float slack so e.g. 0.35 - 0.2 still meets a 0.15 threshold. */
const EPS = 1e-9;

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function trailingAborts(runs: readonly AdaptiveRunRecord[]): number {
  let streak = 0;
  for (let i = runs.length - 1; i >= 0 && runs[i]?.aborted === true; i -= 1) {
    streak += 1;
  }
  return streak;
}

const abortRate = (runs: readonly AdaptiveRunRecord[]): number =>
  runs.length > 0 ? runs.filter((r) => r.aborted).length / runs.length : 0;

const charErrs = (runs: readonly AdaptiveRunRecord[]): number[] =>
  runs.flatMap((r) =>
    !r.aborted && typeof r.accuracy === "number" ? [1 - r.accuracy] : [],
  );

const ikis = (runs: readonly AdaptiveRunRecord[]): number[] =>
  runs.flatMap((r) =>
    !r.aborted && typeof r.meanIkiMs === "number" && r.meanIkiMs > 0
      ? [r.meanIkiMs]
      : [],
  );

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

/**
 * Per-kind Goldilocks auto-pacing: compares the last N "adaptive" runs against
 * the user's own last N "probe" runs and backs `p` off to goldilocksBackoffP on
 * an adaptive abort streak, low adaptive accuracy, or an abort-rate excess over
 * the probe baseline.
 */
export function evaluateGoldilocks(
  recentRuns: readonly AdaptiveRunRecord[],
  policy: AdaptivePolicyConfig = DEFAULT_ADAPTIVE_POLICY,
): GoldilocksResult {
  const allAdaptive = recentRuns.filter((r) => r.kind === "adaptive");
  const adaptive = allAdaptive.slice(-policy.goldilocksWindowRuns);
  const probe = recentRuns
    .filter((r) => r.kind === "probe")
    .slice(-policy.goldilocksWindowRuns);
  const abortStreak = trailingAborts(allAdaptive);

  let reason: GoldilocksReason | null = null;
  const accuracies = adaptive.flatMap((r) =>
    !r.aborted && typeof r.accuracy === "number" ? [r.accuracy] : [],
  );
  const meanAccuracy = mean(accuracies);
  if (abortStreak >= policy.goldilocksMaxAbortStreak) {
    reason = "abort_streak";
  } else if (
    accuracies.length >= policy.goldilocksMinAdaptiveCompletedRuns &&
    meanAccuracy !== null &&
    meanAccuracy < policy.goldilocksMinAccuracy
  ) {
    reason = "low_accuracy";
  } else if (
    probe.length >= policy.goldilocksMinProbeRuns &&
    adaptive.length >= policy.goldilocksMinProbeRuns &&
    abortRate(adaptive) - abortRate(probe) >=
      policy.goldilocksMaxAbortDelta - EPS
  ) {
    reason = "abort_delta";
  }

  const backoffActive = reason !== null;
  return {
    effectiveP: backoffActive
      ? Math.min(policy.adaptiveWordProbability, policy.goldilocksBackoffP)
      : policy.adaptiveWordProbability,
    backoffActive,
    reason,
    abortStreak,
  };
}

/**
 * Session-relative CNS-fatigue detector. Compares the latest window against
 * the session's OWN first runs (never absolute thresholds) and fires only when
 * errors degrade materially (>= +4pp and >= 10%) AND either aborts jump
 * (+15pp or a 12-run streak) or median IKI slows >= 1.15x. A steady
 * peak-hunting session never fires, however long or abort-heavy it is.
 */
export function evaluateCnsFatigue(
  sessionRuns: readonly AdaptiveRunRecord[],
  policy: AdaptivePolicyConfig = DEFAULT_ADAPTIVE_POLICY,
): CnsFatigueResult {
  const none: CnsFatigueResult = { fatigued: false, reason: null };
  if (sessionRuns.length < policy.cnsFatigueMinSessionRuns) return none;
  const early = sessionRuns.slice(0, policy.cnsFatigueBaselineRuns);
  const late = sessionRuns.slice(-policy.cnsFatigueWindowRuns);
  const earlyErr = mean(charErrs(early));
  const lateErr = mean(charErrs(late));
  if (
    earlyErr === null ||
    lateErr === null ||
    lateErr - earlyErr < policy.cnsFatigueCharErrDelta - EPS ||
    lateErr < policy.cnsFatigueMinCharErr - EPS
  ) {
    return none;
  }

  const fire = (reason: CnsFatigueReason): CnsFatigueResult => ({
    fatigued: true,
    reason,
  });
  if (trailingAborts(sessionRuns) >= CNS_FATIGUE_ABORT_STREAK) {
    return fire("abort_streak");
  }
  if (abortRate(late) - abortRate(early) >= policy.cnsFatigueAbortDelta - EPS) {
    return fire("abort_rate");
  }
  const earlyIki = median(ikis(early));
  const lateIki = median(ikis(late));
  if (
    earlyIki !== null &&
    lateIki !== null &&
    lateIki >= policy.cnsFatigueSlowdownRatio * earlyIki
  ) {
    return fire("slowdown_with_errors");
  }
  return none;
}
