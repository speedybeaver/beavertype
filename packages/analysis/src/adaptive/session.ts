import type {
  AdaptiveKind,
  AdaptiveTestMeta,
  OverallDiagnostics,
} from "../types";
import {
  DEFAULT_ADAPTIVE_POLICY,
  type AdaptivePolicyConfig,
  type AdaptiveTarget,
  type Rng,
} from "./policy";
import {
  evaluateCnsFatigue,
  evaluateGoldilocks,
  type AdaptiveRunRecord,
} from "./goldilocks";
import { getCoolingDownTargets, type TargetEfficacyState } from "./efficacy";
import { selectTargets, type WordlistIndex } from "./wordlist";

/** Locked per-goal run parameters; Tab restarts re-sample words with the same lock. */
export type AdaptiveLock = {
  kind: AdaptiveKind;
  /** Exact per-word roll probability (0 for "probe"). */
  p: number;
  policyVersion: string;
  targets: AdaptiveTarget[];
};

/** Pure, JSON-serializable session state (safe for memory or sessionStorage). */
export type AdaptiveSessionState = {
  goalKey: string | null;
  lock: AdaptiveLock | null;
  lastActivityAt: number;
  /** Consecutive aborts under the current lock (missing = 0). */
  abortStreak?: number;
};

export const INITIAL_ADAPTIVE_SESSION: Readonly<AdaptiveSessionState> =
  Object.freeze({ goalKey: null, lock: null, lastActivityAt: 0 });

/** Stable key for goal + mode/mode2/language (+ any extra discriminators the caller passes). */
export function makeGoalKey(parts: {
  goalId?: string;
  mode: string;
  mode2: string | number;
  language: string;
}): string {
  return [parts.goalId ?? "", parts.mode, String(parts.mode2), parts.language]
    .map(encodeURIComponent)
    .join("|");
}

export type ResolveSessionInput = {
  goalKey: string;
  now: number;
  diagnostics: OverallDiagnostics;
  index: WordlistIndex;
  policy?: AdaptivePolicyConfig;
  rng?: Rng;
  excludedTargets?: ReadonlySet<string>;
  /** Per-user bandit state; targets cooling down at `now` are excluded from fresh picks. */
  targetEfficacy?: TargetEfficacyState;
  /** Recent finished runs for this goal (oldest -> newest) for Goldilocks pacing of fresh locks. */
  recentRuns?: readonly AdaptiveRunRecord[];
  /** This session's finished runs (oldest -> newest); CNS fatigue backs `p` off. */
  sessionRuns?: readonly AdaptiveRunRecord[];
};

/**
 * Returns the active lock for the next test (new or restarted). Keeps the
 * existing lock for the same goal unless the session idled out; rolls a fresh
 * one otherwise. An "adaptive" lock that hits goldilocksMaxAbortStreak
 * consecutive aborts re-rolls fresh targets at goldilocksBackoffP and stays
 * "adaptive" (an abort streak never turns into a "probe").
 * Call on every test start, including Tab restarts.
 */
export function resolveSession(
  state: AdaptiveSessionState,
  input: ResolveSessionInput,
): { state: AdaptiveSessionState; lock: AdaptiveLock } {
  const policy = input.policy ?? DEFAULT_ADAPTIVE_POLICY;
  const stillLocked =
    state.lock !== null &&
    state.goalKey === input.goalKey &&
    input.now - state.lastActivityAt < policy.sessionIdleMs;
  let abortStreak = stillLocked ? (state.abortStreak ?? 0) : 0;
  let lock: AdaptiveLock;
  if (!stillLocked || state.lock === null) {
    lock = rollLock(input, policy);
  } else if (
    state.lock.kind === "adaptive" &&
    abortStreak >= policy.goldilocksMaxAbortStreak
  ) {
    lock = rerollAfterAbortStreak(state.lock, input, policy);
    abortStreak = 0;
  } else {
    lock = state.lock;
  }
  return {
    state: {
      goalKey: input.goalKey,
      lock,
      lastActivityAt: input.now,
      abortStreak,
    },
    lock,
  };
}

function excludedFor(input: ResolveSessionInput): Set<string> {
  const out = new Set(input.excludedTargets);
  if (input.targetEfficacy !== undefined) {
    for (const t of getCoolingDownTargets(input.targetEfficacy, input.now)) {
      out.add(t);
    }
  }
  return out;
}

function rerollAfterAbortStreak(
  current: AdaptiveLock,
  input: ResolveSessionInput,
  policy: AdaptivePolicyConfig,
): AdaptiveLock {
  const rng = input.rng ?? Math.random;
  const excluded = excludedFor(input);
  for (const t of current.targets) excluded.add(t.transition);
  let targets = selectTargets(input.diagnostics, input.index, {
    policy,
    rng,
    excludedTargets: excluded,
  });
  if (targets.length === 0) targets = current.targets;
  return {
    kind: "adaptive",
    p: Math.min(policy.adaptiveWordProbability, policy.goldilocksBackoffP),
    policyVersion: policy.policyVersion,
    targets,
  };
}

function rollLock(
  input: ResolveSessionInput,
  policy: AdaptivePolicyConfig,
): AdaptiveLock {
  const rng = input.rng ?? Math.random;
  const probe: AdaptiveLock = {
    kind: "probe",
    p: 0,
    policyVersion: policy.policyVersion,
    targets: [],
  };
  if (input.diagnostics.completedTests < policy.coldStartCompletedTests) {
    return probe;
  }
  if (rng() < policy.probeCadence) return probe;
  const targets = selectTargets(input.diagnostics, input.index, {
    policy,
    rng,
    excludedTargets: excludedFor(input),
  });
  if (targets.length === 0) return probe;
  let p = evaluateGoldilocks(input.recentRuns ?? [], policy).effectiveP;
  if (evaluateCnsFatigue(input.sessionRuns ?? [], policy).fatigued) {
    p = Math.min(p, policy.goldilocksBackoffP);
  }
  return {
    kind: "adaptive",
    p,
    policyVersion: policy.policyVersion,
    targets,
  };
}

/** Aborted test (Tab/Esc restart): keeps the lock so aborts can't re-roll the run kind; counts the abort streak. */
export function onTestAborted(
  state: AdaptiveSessionState,
  now: number,
): AdaptiveSessionState {
  return {
    ...state,
    lastActivityAt: now,
    abortStreak: (state.abortStreak ?? 0) + 1,
  };
}

/** Completed test: unlocks so the next start rolls a fresh lock. */
export function onTestCompleted(
  state: AdaptiveSessionState,
  now: number,
): AdaptiveSessionState {
  return { ...state, lock: null, lastActivityAt: now, abortStreak: 0 };
}

/** Metadata to stamp on RawLogV1_1.adaptive for a run under `lock`. */
export function toAdaptiveTestMeta(lock: AdaptiveLock): AdaptiveTestMeta {
  const meta: AdaptiveTestMeta = {
    kind: lock.kind,
    policyVersion: lock.policyVersion,
    p: lock.p,
  };
  if (lock.targets.length > 0) {
    meta.targets = lock.targets.map((t) => t.transition);
  }
  return meta;
}
