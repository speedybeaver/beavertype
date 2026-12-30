import { realizedWpmGain } from "./adaptive/milestones";
import { SPACE_TOKEN } from "./align";
import type { FingerId } from "./fingerModel";
import { round2 } from "./math";
import type { LogSource } from "./types";

export type SkillCause = "order_error" | "mechanical" | "planning" | "boundary";
export type SkillRecipe = "clean_lock_ramp" | "roll_experiment" | "burst_chain";
export type SkillStage =
  | "queued"
  | "clean_lock"
  | "blend"
  | "consolidating"
  | "mastered"
  | "slipping";

export type ColdCheckRecord = {
  /** UTC "YYYY-MM-DD". */
  day: string;
  effectiveCostMs: number;
  errorRate: number;
  n: number;
  /** This day alone beat the baseline by the promotion margin. */
  passed: boolean;
};

export type SkillTrackEntry = {
  /** e.g. "junc:ld" */
  id: string;
  /** e.g. "ld" */
  feature: string;
  carrierWords: string[];
  cause: SkillCause;
  recipe: SkillRecipe;
  arm: "treated" | "control";
  pairedControlId?: string;
  stage: SkillStage;
  baseline: {
    /** Empirical-Bayes shrunk toward the transition-class mean. */
    effectiveCostMs: number;
    /** Empirical-Bayes shrunk toward the transition-class mean. */
    errorRate: number;
    cleanN: number;
    capturedAt: number;
  };
  coldChecks: ColdCheckRecord[];
  /** 0 until mastered, and 0 again once slipping. */
  netWpmDelta: number;
  /** Last practice or cold check of this junction. */
  updatedAt: number;
};

export type TrainingStateV2 = {
  version: "ts2.0";
  fingerOverrides: Record<string, FingerId>;
  byGoal: Record<
    string,
    {
      skills: SkillTrackEntry[];
      lastSessionEndAt?: number;
    }
  >;
};

export const BASELINE_PRIOR_N = 15;
export const BASELINE_MIN_CLEAN_N = 25;
export const CLEAN_LOCK_HITS = 5;
export const CLEAN_LOCK_MAX_BURSTS = 3;
export const COLD_GAP_MS = 6 * 3_600_000;
export const PROMOTE_MIN_DAYS = 2;
export const PROMOTE_MIN_REPS = 20;
export const DEMOTE_MIN_REPS = 10;
export const COLD_CHECK_RUNS = 2;

const PROMOTE_COST_RATIO = 0.1;
const PROMOTE_COST_MS = 15;
/** Standard errors a gain must clear before it is credited. */
const NOISE_MARGIN = 2.5;
/** Phase 0A real-log audit: per-key jitter, and attempt-to-attempt spread of the same word. */
const REP_JITTER_MS = 19;
const REP_SPREAD = 0.176;
const TYPICAL_RECOVERY_MS = 425;
/** Days of evidence the noise model is worth against the skill's own spread. */
const NOISE_PRIOR_DAYS = 5;
const ACCEPTABLE_ERROR_RATE = 0.05;
const MAX_COLD_RECORDS = 60;
const MASTERED_RECHECK_DAYS = 3;
const MAX_TREATED_PER_COLD_CHECK = 4;
const MS_PER_DAY = 86_400_000;

// ---------------------------------------------------------------- recipes ---

/** A mechanical junction that can't be rolled still gets faster by plain speed work. */
export function routeRecipe(
  cause: SkillCause,
  options: { rollPossible: boolean },
): SkillRecipe {
  if (cause === "order_error") return "clean_lock_ramp";
  if (cause === "mechanical" && options.rollPossible) return "roll_experiment";
  return "burst_chain";
}

/** clean_lock_ramp: right key order, a gap the hardware can resolve, close to the target gap. */
export function passesCleanLockRamp(rep: {
  /** No swap and no skip. */
  rightOrder: boolean;
  gapMs: number;
  targetGapMs: number;
  pollingQuantumMs: number | null;
}): boolean {
  return (
    rep.rightOrder &&
    rep.gapMs >= Math.max(20, 1.5 * (rep.pollingQuantumMs ?? 0)) &&
    Math.abs(rep.gapMs - rep.targetGapMs) <= Math.max(40, 0.5 * rep.targetGapMs)
  );
}

/** roll_experiment: overlap must exceed what release lag and polling can fake. */
export function passesRollExperiment(rep: {
  rightOrder: boolean;
  overlapMs: number;
  pollingQuantumMs: number | null;
}): boolean {
  return (
    rep.rightOrder && rep.overlapMs >= Math.max(5, rep.pollingQuantumMs ?? 0)
  );
}

/** burst_chain: the whole burst clean and within the staircase's current pace. */
export function passesBurstChain(rep: {
  clean: boolean;
  durationMs: number;
  targetMs: number;
}): boolean {
  return rep.clean && rep.durationMs <= rep.targetMs;
}

export type BurstStaircase = {
  targetMs: number;
  /** Consecutive hits at the current pace. */
  streak: number;
};

/** 2-up/1-down: 3% faster after two straight hits, 3% easier after any miss. */
export function stepBurstStaircase(
  state: BurstStaircase,
  hit: boolean,
): BurstStaircase {
  if (!hit) return { targetMs: state.targetMs * 1.03, streak: 0 };
  if (state.streak + 1 < 2) return { ...state, streak: state.streak + 1 };
  return { targetMs: state.targetMs * 0.97, streak: 0 };
}

/** Never traps: five clean hits or three bursts, whichever comes first. */
export function isCleanLockComplete(progress: {
  cleanHits: number;
  bursts: number;
}): boolean {
  return (
    progress.cleanHits >= CLEAN_LOCK_HITS ||
    progress.bursts >= CLEAN_LOCK_MAX_BURSTS
  );
}

export type PracticeEvent =
  | { type: "start" }
  | { type: "clean_lock"; cleanHits: number; bursts: number }
  | { type: "blend_done" };

/** Moves a treated skill through practice; events that don't fit the stage change nothing. */
export function advancePractice(
  entry: SkillTrackEntry,
  event: PracticeEvent,
  now: number,
): SkillTrackEntry {
  if (entry.arm === "control") return entry;
  if (event.type === "start") {
    return entry.stage === "queued" || entry.stage === "slipping"
      ? { ...entry, stage: "clean_lock", updatedAt: now }
      : entry;
  }
  if (event.type === "clean_lock") {
    if (entry.stage !== "clean_lock") return entry;
    return {
      ...entry,
      stage: isCleanLockComplete(event) ? "blend" : "clean_lock",
      updatedAt: now,
    };
  }
  // Only reps from after this round of practice may prove it worked.
  return entry.stage === "blend"
    ? { ...entry, stage: "consolidating", coldChecks: [], updatedAt: now }
    : entry;
}

// ------------------------------------------------------ baseline & queueing ---

export type SkillMeasurement = { effectiveCostMs: number; errorRate: number };

/** One measured junction of the user's, treated candidate or not. */
export type SkillCandidate = SkillMeasurement & {
  feature: string;
  carrierWords: string[];
  cause: SkillCause;
  /** Transition class whose mean the baseline shrinks toward, e.g. "same-finger". */
  transitionClass: string;
  cleanN: number;
};

/** Sample-weighted mean, or null without samples. */
function pool(
  rows: readonly (SkillMeasurement & { n: number })[],
): (SkillMeasurement & { n: number }) | null {
  let n = 0;
  let cost = 0;
  let errors = 0;
  for (const r of rows) {
    n += r.n;
    cost += r.effectiveCostMs * r.n;
    errors += r.errorRate * r.n;
  }
  return n > 0 ? { effectiveCostMs: cost / n, errorRate: errors / n, n } : null;
}

/**
 * Baseline shrunk toward the class mean with a 15-rep prior, or null below 25
 * clean reps. Junctions get queued because they looked bad, so part of that
 * badness is luck; unshrunk, its fading would read as learning.
 */
export function captureBaseline(
  measured: SkillMeasurement & { cleanN: number },
  classMean: SkillMeasurement,
  now: number,
): SkillTrackEntry["baseline"] | null {
  const { cleanN } = measured;
  if (cleanN < BASELINE_MIN_CLEAN_N) return null;
  const blend = (own: number, prior: number): number =>
    (own * cleanN + prior * BASELINE_PRIOR_N) / (cleanN + BASELINE_PRIOR_N);
  return {
    effectiveCostMs: blend(measured.effectiveCostMs, classMean.effectiveCostMs),
    errorRate: blend(measured.errorRate, classMean.errorRate),
    cleanN,
    capturedAt: now,
  };
}

const skillId = (feature: string): string => `junc:${feature}`;

/** How much training `treated` would leak into `control` (0 = disjoint). */
function spillover(treated: SkillCandidate, control: SkillCandidate): number {
  const letters = new Set(
    Array.from(treated.feature).filter((ch) => ch !== SPACE_TOKEN),
  );
  const words = new Set(treated.carrierWords);
  return (
    Array.from(control.feature).filter((ch) => letters.has(ch)).length +
    control.carrierWords.filter((w) => words.has(w)).length
  );
}

/**
 * Queues a treated junction plus its matched control: least spillover first,
 * then same class, then closest cost. Returns [] when the junction is already
 * tracked or has too few reps for a baseline; the control is left out when
 * nothing eligible remains.
 *
 * `measured` must be ALL the user's junctions, not just ranked bottlenecks: it
 * supplies the class means, and a mean over the worst ones is no mean at all.
 */
export function queueSkill(
  candidate: SkillCandidate,
  measured: readonly SkillCandidate[],
  tracked: readonly SkillTrackEntry[],
  options: { now: number; rollPossible: boolean },
): SkillTrackEntry[] {
  const trackedIds = new Set(tracked.map((s) => s.id));
  const toEntry = (
    c: SkillCandidate,
    arm: SkillTrackEntry["arm"],
  ): SkillTrackEntry | null => {
    const classMean =
      pool(
        measured
          .filter((m) => m.transitionClass === c.transitionClass)
          .map((m) => ({ ...m, n: m.cleanN })),
      ) ?? c;
    const baseline = captureBaseline(c, classMean, options.now);
    if (baseline === null || trackedIds.has(skillId(c.feature))) return null;
    return {
      id: skillId(c.feature),
      feature: c.feature,
      carrierWords: c.carrierWords,
      cause: c.cause,
      recipe: routeRecipe(c.cause, options),
      arm,
      stage: "queued",
      baseline,
      coldChecks: [],
      netWpmDelta: 0,
      updatedAt: options.now,
    };
  };

  const treated = toEntry(candidate, "treated");
  if (treated === null) return [];

  let control: SkillTrackEntry | null = null;
  let bestRank: number[] = [];
  for (const m of measured) {
    if (m.feature === candidate.feature) continue;
    const rank = [
      spillover(candidate, m),
      m.transitionClass === candidate.transitionClass ? 0 : 1,
      Math.abs(m.effectiveCostMs - candidate.effectiveCostMs),
    ];
    if (control !== null && !ranksBefore(rank, bestRank)) continue;
    const entry = toEntry(m, "control");
    if (entry === null) continue;
    control = entry;
    bestRank = rank;
  }
  if (control === null) return [treated];
  return [{ ...treated, pairedControlId: control.id }, control];
}

function ranksBefore(a: readonly number[], b: readonly number[]): boolean {
  for (const [i, x] of a.entries()) {
    const y = b[i] as number;
    if (x !== y) return x < y;
  }
  return false;
}

// ------------------------------------------------------------- cold checks ---

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function beatsBaseline(
  baseline: SkillMeasurement,
  now: SkillMeasurement,
): boolean {
  const saved = baseline.effectiveCostMs - now.effectiveCostMs;
  return (
    (now.errorRate < baseline.errorRate ||
      now.errorRate < ACCEPTABLE_ERROR_RATE) &&
    (saved >= baseline.effectiveCostMs * PROMOTE_COST_RATIO ||
      saved >= PROMOTE_COST_MS)
  );
}

/** Effective cost without its error part, which is far noisier. */
const speed = (m: SkillMeasurement): number =>
  m.effectiveCostMs - m.errorRate * TYPICAL_RECOVERY_MS;

/**
 * Per-rep cost saved that noise can't explain, or 0.
 *
 * Effective cost mixes keystroke time with rare, expensive errors: at a 3%
 * error rate and ~425 ms recovery, luck alone swings one rep by ~75 ms, enough
 * to fake a 10% gain over 20 reps routinely. So the two parts are tested
 * separately, each against its own standard error, and only the parts that pass
 * are credited (never more than the total measured drop).
 */
function verifiedSavingMs(
  baseline: SkillTrackEntry["baseline"],
  checks: readonly ColdCheckRecord[],
): number {
  const all = pool(checks);
  if (all === null) return 0;
  const reps = 1 / all.n + 1 / (baseline.cleanN + BASELINE_PRIOR_N);
  const verified = (savedMs: number, repVariance: number): number =>
    savedMs >= NOISE_MARGIN * Math.sqrt(repVariance * reps) ? savedMs : 0;

  // The Phase 0A noise model, gradually replaced by the spread of this skill's own days.
  let spread =
    NOISE_PRIOR_DAYS *
    (REP_JITTER_MS ** 2 + (REP_SPREAD * speed(baseline)) ** 2);
  for (const c of checks) spread += c.n * (speed(c) - speed(all)) ** 2;
  const speedVariance = spread / (NOISE_PRIOR_DAYS + checks.length - 1);

  const p = (baseline.errorRate + all.errorRate) / 2;
  const errorVariance = p * (1 - p) * TYPICAL_RECOVERY_MS ** 2;

  return Math.min(
    baseline.effectiveCostMs - all.effectiveCostMs,
    verified(speed(baseline) - speed(all), speedVariance) +
      verified(
        (baseline.errorRate - all.errorRate) * TYPICAL_RECOVERY_MS,
        errorVariance,
      ),
  );
}

/**
 * Whether the latest >= 10 cold reps gave back at least half of what the
 * passing days had saved. Errors only count from two up: a single typo in ten
 * reps costs more than most gains are worth, and is not a trend.
 */
function hasSlipped(entry: SkillTrackEntry): boolean {
  const { baseline, coldChecks } = entry;
  let first = coldChecks.length;
  let n = 0;
  while (first > 0 && n < DEMOTE_MIN_REPS) {
    first -= 1;
    n += (coldChecks[first] as ColdCheckRecord).n;
  }
  const recent = pool(coldChecks.slice(first));
  const earned = pool(coldChecks.filter((c) => c.passed));
  if (n < DEMOTE_MIN_REPS || recent === null || earned === null) return false;
  const errorsMatter =
    recent.errorRate >= ACCEPTABLE_ERROR_RATE &&
    Math.round(recent.errorRate * n) >= 2;
  const givenBackMs =
    speed(recent) -
    speed(earned) +
    (errorsMatter
      ? (recent.errorRate - earned.errorRate) * TYPICAL_RECOVERY_MS
      : 0);
  return givenBackMs >= (baseline.effectiveCostMs - earned.effectiveCostMs) / 2;
}

export type ColdObservation = SkillMeasurement & {
  source: LogSource;
  n: number;
  /** Goal frequency of the junction and current speed, to price a promotion in WPM. */
  frequencyShare: number;
  trimmedWpm: number | null;
};

/**
 * Folds unprompted reps into a skill, then promotes or demotes it.
 *
 * - consolidating -> mastered: >= 20 reps, >= 2 days that each beat the
 *   baseline, and all reps pooled beating it by more than noise explains.
 *   Pooling everything, instead of the best stretch, is what keeps daily
 *   re-checking from fishing for luck.
 * - mastered -> slipping: see hasSlipped(); the banked WPM goes with it.
 *
 * Reps within 6h of practice are warm and ignored, and a new day only counts
 * >= 6h after the junction was last touched, so a session running past midnight
 * stays one day. Controls are recorded but
 * never change stage.
 */
export function recordColdReps(
  entry: SkillTrackEntry,
  observed: ColdObservation,
  now: number,
): SkillTrackEntry {
  const isCold = observed.source === "free" || observed.source === "cold_check";
  const isWatched =
    entry.arm === "control" ||
    entry.stage === "consolidating" ||
    entry.stage === "mastered";
  if (!isCold || !isWatched || observed.n <= 0) return entry;

  const checks = [...entry.coldChecks];
  const last = checks[checks.length - 1];
  const isRested = now - entry.updatedAt >= COLD_GAP_MS;
  if (last === undefined && !isRested) return entry;
  const today = utcDay(now);
  const sameSitting = last !== undefined && (last.day === today || !isRested);
  if (sameSitting) checks.pop();
  const merged = pool(sameSitting ? [last, observed] : [observed]);
  if (merged === null) return entry;
  checks.push({
    day: sameSitting ? last.day : today,
    ...merged,
    passed: beatsBaseline(entry.baseline, merged),
  });

  const next: SkillTrackEntry = {
    ...entry,
    coldChecks: checks.slice(-MAX_COLD_RECORDS),
    updatedAt: now,
  };
  if (entry.arm === "control") return next;

  if (entry.stage === "mastered") {
    return hasSlipped(next)
      ? { ...next, stage: "slipping", netWpmDelta: 0 }
      : next;
  }

  const all = pool(next.coldChecks);
  if (
    all === null ||
    all.n < PROMOTE_MIN_REPS ||
    next.coldChecks.filter((c) => c.passed).length < PROMOTE_MIN_DAYS ||
    !beatsBaseline(next.baseline, all) ||
    hasSlipped(next)
  ) {
    return next;
  }
  const savedMs = verifiedSavingMs(next.baseline, next.coldChecks);
  if (savedMs <= 0) return next;
  return {
    ...next,
    stage: "mastered",
    netWpmDelta: realizedWpmGain(observed, observed.frequencyShare * savedMs),
  };
}

/** WPM the user has verifiably gained; falls again when a mastered skill slips. */
export function computeHonestSpeedBanked(
  skills: readonly SkillTrackEntry[],
): number {
  return round2(
    skills.reduce(
      (sum, s) =>
        s.arm === "treated" && s.stage === "mastered"
          ? sum + s.netWpmDelta
          : sum,
      0,
    ),
  );
}

export type SessionColdCheck = {
  source: Extract<LogSource, "cold_check">;
  runs: typeof COLD_CHECK_RUNS;
  /** Treated and control junctions mixed; nothing here says which is which. */
  junctions: { id: string; feature: string; carrierWords: string[] }[];
};

/** Consolidating skills are due daily, mastered ones every third day. */
function isDue(skill: SkillTrackEntry, now: number): boolean {
  if (skill.arm !== "treated" || now - skill.updatedAt < COLD_GAP_MS) {
    return false;
  }
  const last = skill.coldChecks[skill.coldChecks.length - 1];
  const daysSince =
    last === undefined
      ? Infinity
      : (Date.parse(utcDay(now)) - Date.parse(last.day)) / MS_PER_DAY;
  if (skill.stage === "consolidating") return daysSince >= 1;
  return skill.stage === "mastered" && daysSince >= MASTERED_RECHECK_DAYS;
}

/**
 * Plans the blinded warm-up check for a session that starts cold (>= 6h after
 * the last one), or null to go straight to Clean Lock. An unknown last session
 * end falls back to each skill's own last-touched time.
 */
export function planSessionColdCheck(
  skills: readonly SkillTrackEntry[],
  now: number,
  lastSessionEndAt: number | undefined,
): SessionColdCheck | null {
  if (lastSessionEndAt !== undefined && now - lastSessionEndAt < COLD_GAP_MS) {
    return null;
  }
  const due = skills
    .filter((s) => isDue(s, now))
    .sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1))
    .slice(0, MAX_TREATED_PER_COLD_CHECK);
  if (due.length === 0) return null;

  const controlIds = new Set(due.map((s) => s.pairedControlId));
  const controls = skills.filter(
    (s) => s.arm === "control" && controlIds.has(s.id),
  );
  return {
    source: "cold_check",
    runs: COLD_CHECK_RUNS,
    // Alphabetical, so position doesn't give the arm away either.
    junctions: [...due, ...controls]
      .sort((a, b) => (a.feature < b.feature ? -1 : 1))
      .map(({ id, feature, carrierWords }) => ({ id, feature, carrierWords })),
  };
}
