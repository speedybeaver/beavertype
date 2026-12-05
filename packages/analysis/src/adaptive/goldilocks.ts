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
  | "error_spike"
  | "abort_rate"
  | "abort_streak"
  | "slowdown_with_errors";

export type CnsFatigueResult = {
  fatigued: boolean;
  reason: CnsFatigueReason | null;
};

/** Consecutive session aborts that count as fatigue on their own. */
export const CNS_FATIGUE_ABORT_STREAK = 12;
const CNS_FATIGUE_RELATIVE_ERR = 1.5;
const CNS_FATIGUE_RELATIVE_ERR_FLOOR = 0.09;
const CNS_FATIGUE_SLOWDOWN_ERR_RISE = 0.02;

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
    abortRate(adaptive) - abortRate(probe) > policy.goldilocksMaxAbortDelta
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
 * Compound CNS-fatigue detector over the current session's runs. Fires on an
 * error spike, a worsening abort rate / long abort streak, or a slowdown that
 * comes WITH an error rise. An IKI slowdown alone never fires (slow and clean
 * is deliberate practice, not fatigue).
 */
export function evaluateCnsFatigue(
  sessionRuns: readonly AdaptiveRunRecord[],
  policy: AdaptivePolicyConfig = DEFAULT_ADAPTIVE_POLICY,
): CnsFatigueResult {
  if (sessionRuns.length < policy.cnsFatigueMinSessionRuns) {
    return { fatigued: false, reason: null };
  }
  const early = sessionRuns.slice(0, policy.cnsFatigueWindowRuns);
  const late = sessionRuns.slice(-policy.cnsFatigueWindowRuns);
  const earlyErr = mean(charErrs(early));
  const lateErr = mean(charErrs(late));
  const errRise =
    earlyErr !== null && lateErr !== null ? lateErr - earlyErr : null;

  const fire = (reason: CnsFatigueReason): CnsFatigueResult => ({
    fatigued: true,
    reason,
  });

  if (
    errRise !== null &&
    earlyErr !== null &&
    lateErr !== null &&
    (errRise >= policy.cnsFatigueCharErrDelta ||
      (lateErr >= CNS_FATIGUE_RELATIVE_ERR * earlyErr &&
        lateErr >= CNS_FATIGUE_RELATIVE_ERR_FLOOR))
  ) {
    return fire("error_spike");
  }
  if (trailingAborts(sessionRuns) >= CNS_FATIGUE_ABORT_STREAK) {
    return fire("abort_streak");
  }
  const lateCompletion = 1 - abortRate(late);
  if (
    lateCompletion < policy.cnsFatigueAbortFloor &&
    lateCompletion < 1 - abortRate(early)
  ) {
    return fire("abort_rate");
  }
  const earlyIki = mean(ikis(early));
  const lateIki = mean(ikis(late));
  if (
    earlyIki !== null &&
    lateIki !== null &&
    lateIki >= policy.cnsFatigueSlowdownRatio * earlyIki &&
    errRise !== null &&
    errRise >= CNS_FATIGUE_SLOWDOWN_ERR_RISE
  ) {
    return fire("slowdown_with_errors");
  }
  return { fatigued: false, reason: null };
}
