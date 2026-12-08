import type { OverallDiagnostics } from "../types";
import { DEFAULT_ADAPTIVE_POLICY, type AdaptivePolicyConfig } from "./policy";

export type TargetEfficacyEntry = {
  targetedRuns: number;
  /** 0 until a non-low-confidence bottleneck row was observed. */
  baselineCostMs: number;
  latestCostMs: number;
  baselineErrorRate?: number;
  latestErrorRate?: number;
  status: "active" | "cooling_down";
  cooldownUntilMs: number | null;
};

/** feature (transition / chunk) -> efficacy; pure JSON, safe for localStorage. */
export type TargetEfficacyState = Record<string, TargetEfficacyEntry>;

const fresh = (): TargetEfficacyEntry => ({
  targetedRuns: 0,
  baselineCostMs: 0,
  latestCostMs: 0,
  status: "active",
  cooldownUntilMs: null,
});

/**
 * Per-user bandit cooldown. Call once per finished (completed or aborted)
 * adaptive run with that run's lock targets and the refreshed diagnostics.
 * After efficacyMinTargetedRuns a target whose cost regressed >= 5% (or
 * errorRate rose >= 4pp) cools down for 24h; after efficacyStagnantTargetedRuns
 * a target that improved < 2% does too. Expired cooldowns reset to a fresh
 * "active" entry (new baseline) on the next targeted run.
 */
export function updateTargetEfficacy(
  state: TargetEfficacyState,
  targetedFeatures: readonly string[],
  diagnostics: OverallDiagnostics,
  now: number,
  policy: AdaptivePolicyConfig = DEFAULT_ADAPTIVE_POLICY,
): TargetEfficacyState {
  const next: TargetEfficacyState = { ...state };
  const rows = new Map(diagnostics.bottlenecks.map((b) => [b.transition, b]));
  for (const feature of new Set(targetedFeatures)) {
    let e = next[feature];
    if (
      e === undefined ||
      (e.status === "cooling_down" && now >= (e.cooldownUntilMs ?? 0))
    ) {
      e = fresh();
    } else if (e.status === "cooling_down") {
      continue;
    } else {
      e = { ...e };
    }
    e.targetedRuns += 1;
    const row = rows.get(feature);
    if (row !== undefined) {
      e.latestCostMs = row.effectiveCostMs;
      e.latestErrorRate = row.errorRate;
      if (e.baselineCostMs <= 0 && row.confidence !== "low") {
        e.baselineCostMs = row.effectiveCostMs;
        e.baselineErrorRate = row.errorRate;
      }
    }
    if (e.baselineCostMs > 0 && e.latestCostMs > 0) {
      const ratio = e.latestCostMs / e.baselineCostMs;
      const errRise =
        e.latestErrorRate !== undefined && e.baselineErrorRate !== undefined
          ? e.latestErrorRate - e.baselineErrorRate
          : 0;
      const regressed =
        e.targetedRuns >= policy.efficacyMinTargetedRuns &&
        (ratio >= policy.efficacyCostWorsenRatio ||
          errRise >= policy.efficacyErrorRateRise - 1e-9);
      const stagnant =
        e.targetedRuns >= policy.efficacyStagnantTargetedRuns &&
        ratio >= policy.efficacyStagnantCostRatio;
      if (regressed || stagnant) {
        e.status = "cooling_down";
        e.cooldownUntilMs = now + policy.efficacyCooldownMs;
      }
    }
    next[feature] = e;
  }
  return next;
}

/** Features still inside their cooldown at `now` (merge into excludedTargets). */
export function getCoolingDownTargets(
  state: TargetEfficacyState,
  now: number,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [feature, e] of Object.entries(state)) {
    if (e.status === "cooling_down" && now < (e.cooldownUntilMs ?? 0)) {
      out.add(feature);
    }
  }
  return out;
}
