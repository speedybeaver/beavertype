import {
  advancePractice,
  BASELINE_MIN_CLEAN_N,
  BASELINE_PRIOR_N,
  buildWordlistIndex,
  PROMOTE_MIN_REPS,
  CLEAN_LOCK_HITS,
  queueSkill,
  recordColdReps,
  SPACE_TOKEN,
  type BottleneckItem,
  type OverallDiagnostics,
  type PersonalFingerModel,
  type RawLogV1_1,
  type SkillCandidate,
  type SkillCause,
  type SkillTrackEntry,
  type TrainingStateV2,
} from "@monkeytype/analysis";

import { goalKeyOf, toRunSample } from "../../../analysis/adaptive";
import { type LocalGoal, toGoalSpec } from "../../../analysis/goals";
import {
  initTrainSession,
  LANDING_MODE_STORAGE_KEY,
} from "../../../analysis/trainSession";
import { updateTrainingState } from "../../../analysis/trainingState";

export const UP_NEXT_COUNT = 3;
const MAX_CARRIER_WORDS = 50;
const MS_PER_MINUTE = 60_000;
const MS_PER_CHAR_AT_1_WPM = 12_000;
const HALF_DAY_MS = 12 * 3_600_000;

// ---------------------------------------------------------------- skills ---

/** Practised skills of a goal, or of every goal when null (each junction once). */
export function treatedSkills(
  state: TrainingStateV2,
  goal: LocalGoal | null,
): SkillTrackEntry[] {
  const lists =
    goal === null
      ? Object.values(state.byGoal)
      : [state.byGoal[goalKeyOf(toGoalSpec(goal))]];
  const best = new Map<string, SkillTrackEntry>();
  for (const skill of lists.flatMap((list) => list?.skills ?? [])) {
    // controls stay out of sight, or the comparison would no longer be blind
    if (skill.arm !== "treated") continue;
    // the same junction mastered under two goals is still one gain
    const seen = best.get(skill.id);
    if (seen === undefined || skill.netWpmDelta > seen.netWpmDelta) {
      best.set(skill.id, skill);
    }
  }
  return [...best.values()];
}

/** Noon UTC of a "YYYY-MM-DD" day. */
export const dayToMs = (day: string): number => Date.parse(day) + HALF_DAY_MS;

/**
 * The day a skill was promoted, or null if it isn't mastered. Entries don't
 * store it, so this replays their cold checks through the promotion rule.
 */
export function masteredOn(skill: SkillTrackEntry): string | null {
  if (skill.stage !== "mastered") return null;
  let replay: SkillTrackEntry = {
    ...skill,
    stage: "consolidating",
    coldChecks: [],
    updatedAt: 0,
  };
  for (const check of skill.coldChecks) {
    replay = recordColdReps(
      replay,
      { ...check, source: "cold_check", frequencyShare: 0, trimmedWpm: null },
      dayToMs(check.day),
    );
    if (replay.stage === "mastered") return check.day;
  }
  return null;
}

// ----------------------------------------------------------------- speed ---

export type SpeedDay = { day: string; wpm: number; runs: number };
export type TestSpeed = {
  median: number | null;
  p90: number | null;
  runs: number;
  /** Median per UTC day, oldest first. */
  days: SpeedDay[];
};

/** Linear-interpolated quantile of an ascending list. */
function quantile(sorted: readonly number[], q: number): number | null {
  const at = (sorted.length - 1) * q;
  const low = sorted[Math.floor(at)];
  const high = sorted[Math.ceil(at)];
  if (low === undefined || high === undefined) return null;
  return low + (high - low) * (at - Math.floor(at));
}

/** UTC like the cold checks' days, so mastery dots land on the right test day. */
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * Speed over finished runs whose words weren't picked to target weaknesses:
 * drills, cold checks and adaptive runs are harder on purpose.
 */
export function summarizeTestSpeed(logs: readonly RawLogV1_1[]): TestSpeed {
  const all: number[] = [];
  const byDay = new Map<string, number[]>();
  for (const log of logs) {
    if (log.settings.source !== "free" || log.adaptive?.kind === "adaptive") {
      continue;
    }
    const { wpm } = toRunSample(log);
    if (wpm === undefined) continue;
    all.push(wpm);
    const day = utcDay(log.startedAt);
    byDay.set(day, [...(byDay.get(day) ?? []), wpm]);
  }
  const ascending = (values: number[]): number[] =>
    values.sort((a, b) => a - b);
  ascending(all);
  return {
    median: quantile(all, 0.5),
    p90: quantile(all, 0.9),
    runs: all.length,
    days: [...byDay]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([day, wpms]) => ({
        day,
        wpm: quantile(ascending(wpms), 0.5) ?? 0,
        runs: wpms.length,
      })),
  };
}

// --------------------------------------------------------------- up next ---

export type UpNextSkill = SkillCandidate & {
  rollPossible: boolean;
  /** Upper estimate, shrunk for junctions with few samples. */
  wpmGain: number;
  minutes: number;
};

function skillCause(item: BottleneckItem): SkillCause {
  if (item.isWordBoundary) return "boundary";
  switch (item.primaryCause) {
    case "rollover_race":
      return "order_error";
    case "hop":
    case "skip":
      return "mechanical";
    case "boundary_race":
      return "boundary";
    default:
      return "planning";
  }
}

/** Whether every step of a feature moves to a different finger. */
function canRoll(
  feature: string,
  codeByLabel: ReadonlyMap<string, string>,
  model: PersonalFingerModel,
): boolean {
  const fingers = Array.from(feature, (char) => {
    if (char === SPACE_TOKEN) return "thumb";
    return model.keys[codeByLabel.get(char) ?? ""]?.finger;
  });
  return fingers.every(
    (finger, i) => finger !== undefined && finger !== fingers[i - 1],
  );
}

/** Every measured junction, ready for queueSkill(): it needs them all. */
export function toSkillCandidates(
  bottlenecks: readonly BottleneckItem[],
  words: readonly string[],
): SkillCandidate[] {
  const index = buildWordlistIndex(words);
  return bottlenecks.map((item) => ({
    feature: item.transition,
    carrierWords: [...(index.byTransition.get(item.transition)?.values() ?? [])]
      .flat()
      .sort((a, b) => a - b)
      .slice(0, MAX_CARRIER_WORDS)
      .map((i) => index.words[i] as string),
    cause: skillCause(item),
    // chunks are timed over two steps, so they only compare to each other
    transitionClass:
      item.featureKind === "chunk" ? "chunk" : item.biomechanicalClass,
    cleanN: Math.round(item.rawN * (1 - item.errorRate)),
    effectiveCostMs: item.effectiveCostMs,
    errorRate: item.errorRate,
  }));
}

/** Untracked junctions with the most WPM to gain per minute of practice. */
export function rankUpNext(input: {
  diagnostics: OverallDiagnostics;
  candidates: readonly SkillCandidate[];
  tracked: readonly SkillTrackEntry[];
  model: PersonalFingerModel;
  keyLabels: Readonly<Record<string, string>>;
}): UpNextSkill[] {
  const { diagnostics, candidates, tracked, model, keyLabels } = input;
  const wpm = diagnostics.trimmedWpm ?? diagnostics.medianWpm;
  if (wpm === null || wpm <= 0) return [];
  const trackedFeatures = new Set(tracked.map((s) => s.feature));
  const gains = new Map(
    diagnostics.bottlenecks.map((b) => [b.transition, b.estimatedWpmGain]),
  );
  const codeByLabel = new Map(
    Object.entries(keyLabels).map(([code, label]) => [
      label.toLowerCase(),
      code,
    ]),
  );

  const ranked: UpNextSkill[] = [];
  for (const candidate of candidates) {
    const { feature, carrierWords, cleanN } = candidate;
    if (
      trackedFeatures.has(feature) ||
      cleanN < BASELINE_MIN_CLEAN_N ||
      carrierWords.length === 0
    ) {
      continue;
    }
    const wpmGain =
      (gains.get(feature) ?? 0) * (cleanN / (cleanN + BASELINE_PRIOR_N));
    if (wpmGain <= 0) continue;
    // one round of practice: the clean hits, then enough reps to prove it
    const chars =
      carrierWords.reduce((sum, word) => sum + word.length + 1, 0) /
      carrierWords.length;
    const minutes =
      ((CLEAN_LOCK_HITS + PROMOTE_MIN_REPS) *
        chars *
        (MS_PER_CHAR_AT_1_WPM / wpm)) /
      MS_PER_MINUTE;
    ranked.push({
      ...candidate,
      rollPossible: canRoll(feature, codeByLabel, model),
      wpmGain,
      minutes,
    });
  }
  ranked.sort((a, b) => b.wpmGain / b.minutes - a.wpmGain / a.minutes);

  // "th" and "the" are the same practice: keep the better of the two
  const picked: UpNextSkill[] = [];
  for (const skill of ranked) {
    if (picked.length === UP_NEXT_COUNT) break;
    const overlaps = picked.some(
      (p) =>
        p.feature.includes(skill.feature) || skill.feature.includes(p.feature),
    );
    if (!overlaps) picked.push(skill);
  }
  return picked;
}

// -------------------------------------------------------------- training ---

/**
 * Makes a junction the active training target: starts it and moves it to the
 * front of the goal's list, where the test page looks for it. Queues it (with
 * its matched control) first if it isn't tracked yet. False when there is too
 * little data to measure progress against.
 */
export function startTraining(
  goal: LocalGoal,
  feature: string,
  queue: {
    candidate: UpNextSkill;
    measured: readonly SkillCandidate[];
  } | null,
  now: number = Date.now(),
): boolean {
  const goalKey = goalKeyOf(toGoalSpec(goal));
  let started = false;
  updateTrainingState((state) => {
    const list = state.byGoal[goalKey];
    const tracked = list?.skills ?? [];
    const { candidate, measured } = queue ?? {};
    const skills =
      candidate === undefined || measured === undefined
        ? tracked
        : [
            ...queueSkill(candidate, measured, tracked, {
              now,
              rollPossible: candidate.rollPossible,
            }),
            ...tracked,
          ];
    const target = skills.find(
      (s) => s.arm === "treated" && s.feature === feature,
    );
    if (target === undefined) return state;
    started = true;
    return {
      ...state,
      byGoal: {
        ...state.byGoal,
        [goalKey]: {
          ...list,
          skills: [
            {
              ...advancePractice(target, { type: "start" }, now),
              updatedAt: now,
            },
            ...skills.filter((s) => s !== target),
          ],
        },
      },
    };
  });
  if (started) {
    try {
      window.localStorage.setItem(LANDING_MODE_STORAGE_KEY, "train");
    } catch {
      // storage blocked: train is the default mode anyway
    }
    // The test page sets its session up once per goal, so restart it here.
    // This also rereads the mode above.
    initTrainSession({ goalKey, now, force: true });
  }
  return started;
}
