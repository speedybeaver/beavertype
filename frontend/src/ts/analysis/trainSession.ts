import {
  advancePractice,
  buildPersonalFingerModel,
  CLEAN_LOCK_HITS,
  CLEAN_LOCK_MAX_BURSTS,
  exhibitsRollover,
  isCleanLockComplete,
  passesBurstChain,
  passesCleanLockRamp,
  passesRollExperiment,
  planSessionColdCheck,
  PRESCRIBE_MIN_CONFIDENCE,
  queueSkill,
  recordColdReps,
  stepBurstStaircase,
  type BurstStaircase,
  type CodePairBucketStats,
  type FingerId,
  type LogSource,
  type PersonalFingerModel,
  type SessionColdCheck,
  type SkillCandidate,
  type SkillCause,
  type SkillRecipe,
  type SkillTrackEntry,
  type TrainingStateV2,
} from "@monkeytype/analysis";
import { createSignal } from "solid-js";

import { goalKeyOf } from "./adaptive";
import { getActiveGoal, toGoalSpec } from "./goals";
import { getTrainingState, updateTrainingState } from "./trainingState";

export const LANDING_MODE_STORAGE_KEY = "beavertype:sessionMode";
export const CLEAN_LOCK_BURST_WORDS = 12;
export const BLEND_TARGET_RUNS = 2;
export const DEFAULT_TRAIN_GOAL_KEY = "english:words:25";
/** Skip cold check when /analysis just moved a skill into clean_lock. */
const EXPLICIT_START_BYPASS_MS = 10_000;

export type LandingMode = "train" | "test";
export type TrainPhase = "cold_check" | "clean_lock" | "blend" | "idle";
export type DotOutcome = "hit" | "miss";

export type CleanLockPayoff = {
  feature: string;
  beforeSwapPct: number;
  afterSwapPct: number;
  beforeGapMs: number;
  afterGapMs: number;
  label: string;
};

export type MasteredChip = {
  feature: string;
  netWpmDelta: number;
  goalKey: string;
};

export type RepSample = {
  rightOrder: boolean;
  gapMs: number;
  overlapMs: number;
  durationMs: number;
  clean: boolean;
  swapped: boolean;
};

export type TimingBar = {
  code: string;
  label: string;
  /** Press start relative to clip start (ms). */
  startMs: number;
  /** Hold duration (ms). */
  holdMs: number;
  /** Overlap with previous key (ms), positive = rollover. */
  overlapMs: number;
  isError: boolean;
};

export type DidVsShouldData = {
  feature: string;
  cause: SkillCause;
  recipe: SkillRecipe;
  /** 4–6 ANSI key codes centered around the active junction. */
  clusterCodes: string[];
  activeCodes: string[];
  /** Human-readable statement referencing the user's own clean reps. */
  cleanRateText: string;
  didBars: TimingBar[];
  shouldBars: TimingBar[];
  fingerModel: PersonalFingerModel;
  /** Only true when every active key's inferred/user finger meets >= 0.75. */
  canShowFingerBadges: boolean;
  didSwapPct: number;
  shouldSwapPct: number;
  didGapMs: number;
  shouldGapMs: number;
};

export type TrainUiSnapshot = {
  mode: LandingMode;
  phase: TrainPhase;
  goalKey: string;
  activeSkill: SkillTrackEntry | null;
  coldCheck: SessionColdCheck | null;
  coldCheckRunIndex: number;
  cleanDots: DotOutcome[];
  cleanHits: number;
  burstsCompleted: number;
  blendRunsCompleted: number;
  payoff: CleanLockPayoff | null;
  masteredChip: MasteredChip | null;
  ribbonText: string | null;
};

function readInitialLandingMode(): LandingMode {
  try {
    const raw = window.localStorage.getItem(LANDING_MODE_STORAGE_KEY);
    return raw === "test" ? "test" : "train";
  } catch {
    return "train";
  }
}

function writeLandingMode(mode: LandingMode): void {
  try {
    window.localStorage.setItem(LANDING_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors in private browsing.
  }
}

const [landingMode, setLandingModeSignal] = createSignal<LandingMode>(
  readInitialLandingMode(),
);
const [phase, setPhase] = createSignal<TrainPhase>("idle");
const [goalKey, setGoalKey] = createSignal<string>(DEFAULT_TRAIN_GOAL_KEY);
const [activeSkillId, setActiveSkillId] = createSignal<string | null>(null);
const [coldCheck, setColdCheck] = createSignal<SessionColdCheck | null>(null);
const [coldCheckRunIndex, setColdCheckRunIndex] = createSignal(0);
const [cleanDots, setCleanDots] = createSignal<DotOutcome[]>([]);
const [burstsCompleted, setBurstsCompleted] = createSignal(0);
const [blendRunsCompleted, setBlendRunsCompleted] = createSignal(0);
const [payoff, setPayoff] = createSignal<CleanLockPayoff | null>(null);
const [masteredChip, setMasteredChip] = createSignal<MasteredChip | null>(null);
const [previewCollapsed, setPreviewCollapsed] = createSignal(false);
const [sessionInitialized, setSessionInitialized] = createSignal(false);

let burstStaircase: BurstStaircase = { targetMs: 650, streak: 0 };
let latestCodePairs: Record<string, CodePairBucketStats> = {};
let latestPollingQuantumMs: number | null = null;
let drawCounter = 0;

/** Recent rep stats captured during the current Clean Lock focus for Before->After payoff. */
let cleanLockAttemptSwaps = 0;
let cleanLockAttemptTotal = 0;
let cleanLockGapSumMs = 0;
let cleanLockGapCount = 0;

const CLUSTER_NEIGHBORS: Readonly<Record<string, readonly string[]>> = {
  KeyQ: ["KeyW", "KeyA", "KeyS"],
  KeyW: ["KeyQ", "KeyE", "KeyA", "KeyS", "KeyD"],
  KeyE: ["KeyW", "KeyR", "KeyS", "KeyD", "KeyF"],
  KeyR: ["KeyE", "KeyT", "KeyD", "KeyF", "KeyG"],
  KeyT: ["KeyR", "KeyY", "KeyF", "KeyG", "KeyH"],
  KeyY: ["KeyT", "KeyU", "KeyG", "KeyH", "KeyJ"],
  KeyU: ["KeyY", "KeyI", "KeyH", "KeyJ", "KeyK"],
  KeyI: ["KeyU", "KeyO", "KeyJ", "KeyK", "KeyL"],
  KeyO: ["KeyI", "KeyP", "KeyK", "KeyL", "Semicolon"],
  KeyP: ["KeyO", "KeyL", "Semicolon"],
  KeyA: ["KeyQ", "KeyW", "KeyS", "KeyZ", "KeyX"],
  KeyS: ["KeyW", "KeyE", "KeyA", "KeyD", "KeyZ", "KeyX"],
  KeyD: ["KeyE", "KeyR", "KeyS", "KeyF", "KeyC"],
  KeyF: ["KeyR", "KeyT", "KeyD", "KeyG", "KeyV"],
  KeyG: ["KeyT", "KeyY", "KeyF", "KeyH", "KeyB"],
  KeyH: ["KeyY", "KeyU", "KeyG", "KeyJ", "KeyN"],
  KeyJ: ["KeyU", "KeyI", "KeyH", "KeyK", "KeyM"],
  KeyK: ["KeyI", "KeyO", "KeyJ", "KeyL", "Comma"],
  KeyL: ["KeyO", "KeyP", "KeyK", "Semicolon", "Period"],
  KeyZ: ["KeyA", "KeyS", "KeyX"],
  KeyX: ["KeyS", "KeyD", "KeyZ", "KeyC"],
  KeyC: ["KeyD", "KeyF", "KeyX", "KeyV"],
  KeyV: ["KeyF", "KeyG", "KeyC", "KeyB"],
  KeyB: ["KeyG", "KeyH", "KeyV", "KeyN"],
  KeyN: ["KeyH", "KeyJ", "KeyB", "KeyM"],
  KeyM: ["KeyJ", "KeyK", "KeyN", "Comma"],
  Semicolon: ["KeyO", "KeyP", "KeyL", "Period", "Slash"],
  Comma: ["KeyJ", "KeyK", "KeyM", "Period"],
  Period: ["KeyK", "KeyL", "Comma", "Slash"],
  Slash: ["KeyL", "Semicolon", "Period"],
};

function charToCode(ch: string): string | null {
  const lower = ch.toLowerCase();
  if (lower >= "a" && lower <= "z") return `Key${lower.toUpperCase()}`;
  if (lower === " " || lower === "␣") return "Space";
  if (lower === ";") return "Semicolon";
  if (lower === ",") return "Comma";
  if (lower === ".") return "Period";
  if (lower === "/") return "Slash";
  return null;
}

function codeToLabel(code: string): string {
  if (code.startsWith("Key")) return code.slice(3).toUpperCase();
  if (code === "Space") return "␣";
  if (code === "Semicolon") return ";";
  if (code === "Comma") return ",";
  if (code === "Period") return ".";
  if (code === "Slash") return "/";
  return code;
}

function getGoalBucket(
  state: TrainingStateV2,
  key: string,
): { skills: SkillTrackEntry[]; lastSessionEndAt?: number } {
  return state.byGoal[key] ?? { skills: [], lastSessionEndAt: undefined };
}

function getSkillsForGoal(key: string): SkillTrackEntry[] {
  return getGoalBucket(getTrainingState(), key).skills;
}

/** The active goal's key once skills are queued for it (on /analysis). */
function storedGoalKey(): string {
  const goal = getActiveGoal();
  const key = goal === null ? null : goalKeyOf(toGoalSpec(goal));
  return key !== null && getSkillsForGoal(key).length > 0
    ? key
    : DEFAULT_TRAIN_GOAL_KEY;
}

function findSkill(key: string, id: string | null): SkillTrackEntry | null {
  if (id === null) return null;
  return getSkillsForGoal(key).find((s) => s.id === id) ?? null;
}

function pickNextActiveSkill(
  skills: readonly SkillTrackEntry[],
): SkillTrackEntry | null {
  const treated = skills.filter((s) => s.arm === "treated");
  return (
    treated.find((s) => s.stage === "clean_lock") ??
    treated.find((s) => s.stage === "blend") ??
    treated.find((s) => s.stage === "slipping") ??
    treated.find((s) => s.stage === "queued") ??
    null
  );
}

function updateSkillInState(
  key: string,
  skillId: string,
  updater: (entry: SkillTrackEntry) => SkillTrackEntry,
  lastSessionEndAt?: number,
): SkillTrackEntry | null {
  let updatedEntry: SkillTrackEntry | null = null;
  updateTrainingState((state) => {
    const bucket = getGoalBucket(state, key);
    let changed = false;
    const skills = bucket.skills.map((s) => {
      if (s.id !== skillId) return s;
      const next = updater(s);
      if (next !== s) changed = true;
      updatedEntry = next;
      return next;
    });
    if (!changed && lastSessionEndAt === undefined) return state;
    return {
      ...state,
      byGoal: {
        ...state.byGoal,
        [key]: {
          skills,
          lastSessionEndAt: lastSessionEndAt ?? bucket.lastSessionEndAt,
        },
      },
    };
  });
  return updatedEntry;
}

function resetCleanLockCounters(): void {
  setCleanDots([]);
  setBurstsCompleted(0);
  cleanLockAttemptSwaps = 0;
  cleanLockAttemptTotal = 0;
  cleanLockGapSumMs = 0;
  cleanLockGapCount = 0;
  burstStaircase = { targetMs: 650, streak: 0 };
}

function enterCleanLockFor(
  key: string,
  skill: SkillTrackEntry,
  now: number,
): void {
  const next =
    skill.stage === "queued" || skill.stage === "slipping"
      ? (updateSkillInState(key, skill.id, (s) =>
          advancePractice(s, { type: "start" }, now),
        ) ?? skill)
      : skill;
  setActiveSkillId(next.id);
  if (next.stage === "blend") {
    setPhase("blend");
    setBlendRunsCompleted(0);
    setPreviewCollapsed(true);
  } else {
    setPhase("clean_lock");
    resetCleanLockCounters();
    setPreviewCollapsed(false);
  }
}

// ------------------------------------------------------------ public API ---

export function getLandingMode(): LandingMode {
  return landingMode();
}

export function isTrainMode(): boolean {
  return landingMode() === "train";
}

export function isTestMode(): boolean {
  return landingMode() === "test";
}

export function setLandingMode(mode: LandingMode): void {
  if (landingMode() === mode) return;
  setLandingModeSignal(mode);
  writeLandingMode(mode);
  if (mode === "train") {
    setMasteredChip(null);
    setPreviewCollapsed(false);
  } else {
    setPreviewCollapsed(true);
  }
}

export function getTrainPhase(): TrainPhase {
  return phase();
}

export function getActiveSkill(): SkillTrackEntry | null {
  return findSkill(goalKey(), activeSkillId());
}

export function getColdCheck(): SessionColdCheck | null {
  return coldCheck();
}

export function getColdCheckRunIndex(): number {
  return coldCheckRunIndex();
}

export function getCleanDots(): DotOutcome[] {
  return cleanDots();
}

export function getCleanHitsCount(): number {
  return cleanDots().filter((d) => d === "hit").length;
}

export function getBurstsCompleted(): number {
  return burstsCompleted();
}

export function getBlendRunsCompleted(): number {
  return blendRunsCompleted();
}

export function getCleanLockPayoff(): CleanLockPayoff | null {
  return payoff();
}

export function clearCleanLockPayoff(): void {
  setPayoff(null);
}

export function getMasteredChip(): MasteredChip | null {
  return masteredChip();
}

export function dismissMasteredChip(): void {
  setMasteredChip(null);
}

export function isPreviewCollapsed(): boolean {
  return previewCollapsed();
}

export function collapsePreview(): void {
  if (!previewCollapsed()) {
    setPreviewCollapsed(true);
  }
}

/** Called before a run renders (e.g. Tab restart) so the preview re-shows during Clean Lock. */
export function resetPreviewForNewRun(): void {
  if (isTrainMode() && phase() === "clean_lock" && getActiveSkill() !== null) {
    setPreviewCollapsed(false);
  } else {
    setPreviewCollapsed(true);
  }
}

/** Synchronous tag for LogSettingsV1_1.source and PB gating. */
export function getActiveLogSource(): LogSource {
  if (isTestMode()) return "free";
  if (phase() === "cold_check") return "cold_check";
  return "drill";
}

/** Train runs never count toward official PBs or leaderboards. */
export function isTrainRun(): boolean {
  return isTrainMode();
}

/** Returns 12 words during Clean Lock bursts, or null to respect normal config. */
export function getTrainWordLimit(): number | null {
  if (isTestMode()) return null;
  if (phase() === "clean_lock" && getActiveSkill() !== null) {
    return CLEAN_LOCK_BURST_WORDS;
  }
  return null;
}

export function getRibbonText(): string | null {
  if (isTestMode()) return null;
  if (phase() === "cold_check") {
    const cc = coldCheck();
    if (cc === null) return null;
    const current = Math.min(coldCheckRunIndex() + 1, cc.runs);
    return `Warm-up & check-in · ${current}/${cc.runs}`;
  }
  const skill = getActiveSkill();
  if (skill === null) return null;
  if (phase() === "clean_lock") {
    return `Focus: ${skill.feature} · Clean Lock`;
  }
  if (phase() === "blend") {
    return `Focus: ${skill.feature} · Blend ${Math.min(blendRunsCompleted() + 1, BLEND_TARGET_RUNS)}/${BLEND_TARGET_RUNS}`;
  }
  return null;
}

export function getTrainUiSnapshot(): TrainUiSnapshot {
  return {
    mode: landingMode(),
    phase: phase(),
    goalKey: goalKey(),
    activeSkill: getActiveSkill(),
    coldCheck: coldCheck(),
    coldCheckRunIndex: coldCheckRunIndex(),
    cleanDots: cleanDots(),
    cleanHits: getCleanHitsCount(),
    burstsCompleted: burstsCompleted(),
    blendRunsCompleted: blendRunsCompleted(),
    payoff: payoff(),
    masteredChip: masteredChip(),
    ribbonText: getRibbonText(),
  };
}

export function setTrainDiagnosticsContext(input: {
  goalKey?: string;
  codePairs?: Record<string, CodePairBucketStats>;
  pollingQuantumMs?: number | null;
}): void {
  if (input.goalKey !== undefined) setGoalKey(input.goalKey);
  if (input.codePairs !== undefined) latestCodePairs = input.codePairs;
  if (input.pollingQuantumMs !== undefined) {
    latestPollingQuantumMs = input.pollingQuantumMs;
  }
}

/**
 * Seeds a skill + matched control from measured candidates if the goal has no
 * active treated skill yet. Safe to call repeatedly.
 */
export function ensureSkillQueued(
  candidate: SkillCandidate,
  measured: readonly SkillCandidate[],
  options: { goalKey?: string; now?: number; rollPossible?: boolean } = {},
): SkillTrackEntry[] {
  const key = options.goalKey ?? goalKey();
  const now = options.now ?? Date.now();
  const existing = getSkillsForGoal(key);
  const entries = queueSkill(candidate, measured, existing, {
    now,
    rollPossible: options.rollPossible ?? false,
  });
  if (entries.length === 0) return [];
  updateTrainingState((state) => {
    const bucket = getGoalBucket(state, key);
    return {
      ...state,
      byGoal: {
        ...state.byGoal,
        [key]: {
          ...bucket,
          skills: [...bucket.skills, ...entries],
        },
      },
    };
  });
  return entries;
}

/**
 * Initializes the Train session at launch or after a goal switch:
 * - If returning after >= 6h with due consolidating/mastered skills, serves
 *   2 blinded warm-up cold-check runs mixing treated & paired control junctions.
 * - Otherwise skips straight to Clean Lock on run 1!
 */
export function initTrainSession(
  options: {
    goalKey?: string;
    now?: number;
    force?: boolean;
  } = {},
): TrainPhase {
  const key = options.goalKey ?? storedGoalKey();
  const goalSwitched = key !== goalKey();
  setGoalKey(key);
  if (sessionInitialized() && !goalSwitched && options.force !== true) {
    return phase();
  }

  const now = options.now ?? Date.now();
  // Re-read persisted mode on mount/navigation so "Train this" on /analysis activates Train.
  const persistedMode = readInitialLandingMode();
  if (landingMode() !== persistedMode) {
    setLandingModeSignal(persistedMode);
  }
  const bucket = getGoalBucket(getTrainingState(), key);
  setSessionInitialized(true);
  setPayoff(null);

  const firstActive = pickNextActiveSkill(bucket.skills);
  const explicitlyStarted =
    firstActive?.stage === "clean_lock" &&
    now - firstActive.updatedAt <= EXPLICIT_START_BYPASS_MS;

  const planned = explicitlyStarted
    ? null
    : planSessionColdCheck(bucket.skills, now, bucket.lastSessionEndAt);
  if (planned !== null) {
    setColdCheck(planned);
    setColdCheckRunIndex(0);
    setPhase("cold_check");
    setPreviewCollapsed(true);
    return "cold_check";
  }

  setColdCheck(null);
  setColdCheckRunIndex(0);
  if (firstActive !== null) {
    enterCleanLockFor(key, firstActive, now);
    return phase();
  }

  setActiveSkillId(null);
  setPhase("idle");
  setPreviewCollapsed(true);
  return "idle";
}

/**
 * Picks a word for the active mode:
 * - Test mode: always returns null (100% pure uniform random words).
 * - Cold check: mixes carrier words across all blinded junctions evenly.
 * - Clean Lock: serves carrier words for the active junction.
 * - Blend: mixes carrier words (~40%) with uniform random words (~60%).
 */
export function pickNextTrainWord(randomWord: () => string): string | null {
  if (isTestMode()) return null;

  const currentPhase = phase();
  if (currentPhase === "cold_check") {
    const cc = coldCheck();
    if (cc === null || cc.junctions.length === 0) return null;
    const junc = cc.junctions[drawCounter % cc.junctions.length];
    drawCounter++;
    if (junc === undefined || junc.carrierWords.length === 0) return null;
    const word =
      junc.carrierWords[
        Math.floor(drawCounter / cc.junctions.length) % junc.carrierWords.length
      ];
    return word ?? randomWord();
  }

  const skill = getActiveSkill();
  if (skill === null || skill.carrierWords.length === 0) return null;

  if (currentPhase === "clean_lock") {
    const word = skill.carrierWords[drawCounter % skill.carrierWords.length];
    drawCounter++;
    return word ?? randomWord();
  }

  if (currentPhase === "blend") {
    drawCounter++;
    // ~40% carrier words for the single target junction, ~60% uniform random
    if (drawCounter % 5 < 2) {
      const word = skill.carrierWords[drawCounter % skill.carrierWords.length];
      return word ?? randomWord();
    }
    return randomWord();
  }

  return null;
}

/** Evaluates a single target rep against the active skill's recipe. */
export function evaluateCleanLockRep(
  skill: SkillTrackEntry,
  rep: RepSample,
): boolean {
  const targetGapMs = Math.max(
    45,
    Math.min(180, Math.round(skill.baseline.effectiveCostMs * 0.85)),
  );
  if (skill.recipe === "clean_lock_ramp") {
    return passesCleanLockRamp({
      rightOrder: rep.rightOrder,
      gapMs: rep.gapMs,
      targetGapMs,
      pollingQuantumMs: latestPollingQuantumMs,
    });
  }
  if (skill.recipe === "roll_experiment") {
    return passesRollExperiment({
      rightOrder: rep.rightOrder,
      overlapMs: rep.overlapMs,
      pollingQuantumMs: latestPollingQuantumMs,
    });
  }
  const hit = passesBurstChain({
    clean: rep.clean,
    durationMs: rep.durationMs,
    targetMs: burstStaircase.targetMs,
  });
  burstStaircase = stepBurstStaircase(burstStaircase, hit);
  return hit;
}

/**
 * Records a completed Clean Lock rep dot (`●` green hit or muted miss).
 * Never traps: graduates to Blend at 5 green dots OR 3 bursts.
 */
export function recordCleanLockRep(rep: RepSample): DotOutcome | null {
  if (isTestMode() || phase() !== "clean_lock") return null;
  const skill = getActiveSkill();
  if (skill === null) return null;

  cleanLockAttemptTotal++;
  if (rep.swapped) cleanLockAttemptSwaps++;
  if (rep.gapMs > 0) {
    cleanLockGapSumMs += rep.gapMs;
    cleanLockGapCount++;
  }

  const passed = evaluateCleanLockRep(skill, rep);
  const outcome: DotOutcome = passed ? "hit" : "miss";
  setCleanDots((prev) => {
    const next = [...prev, outcome];
    return next.slice(-CLEAN_LOCK_HITS);
  });
  return outcome;
}

/**
 * Called when a Train run completes:
 * - cold_check: advances 1/2 -> 2/2 -> Clean Lock (after recording observations)
 * - clean_lock: increments bursts; graduates to Blend at 5 green dots OR 3 bursts
 * - blend: increments blendRuns; after BLEND_TARGET_RUNS moves skill to consolidating
 */
export function onTrainRunCompleted(
  options: {
    now?: number;
    repSamples?: readonly RepSample[];
    coldObservations?: Readonly<
      Record<
        string,
        {
          effectiveCostMs: number;
          errorRate: number;
          n: number;
          frequencyShare: number;
          trimmedWpm: number | null;
        }
      >
    >;
  } = {},
): void {
  const now = options.now ?? Date.now();
  const key = goalKey();

  if (isTestMode()) {
    if (options.coldObservations !== undefined) {
      recordTestModeColdChecks(options.coldObservations, now);
    }
    return;
  }

  const currentPhase = phase();

  if (currentPhase === "cold_check") {
    const cc = coldCheck();
    if (options.coldObservations !== undefined) {
      for (const [feature, obs] of Object.entries(options.coldObservations)) {
        const match = getSkillsForGoal(key).find((s) => s.feature === feature);
        if (match === undefined) continue;
        updateSkillInState(key, match.id, (entry) =>
          recordColdReps(entry, { ...obs, source: "cold_check" }, now),
        );
      }
    }
    if (cc === null) {
      setPhase("idle");
      return;
    }
    const nextIndex = coldCheckRunIndex() + 1;
    if (nextIndex < cc.runs) {
      setColdCheckRunIndex(nextIndex);
      return;
    }
    setColdCheck(null);
    setColdCheckRunIndex(0);
    const next = pickNextActiveSkill(getSkillsForGoal(key));
    if (next !== null) {
      enterCleanLockFor(key, next, now);
    } else {
      setActiveSkillId(null);
      setPhase("idle");
    }
    return;
  }

  const skill = getActiveSkill();
  if (skill === null) return;

  if (currentPhase === "clean_lock") {
    if (options.repSamples !== undefined) {
      for (const rep of options.repSamples) {
        recordCleanLockRep(rep);
      }
    }
    const nextBursts = burstsCompleted() + 1;
    setBurstsCompleted(nextBursts);
    const hits = getCleanHitsCount();

    if (isCleanLockComplete({ cleanHits: hits, bursts: nextBursts })) {
      const beforeSwapPct = Math.round(skill.baseline.errorRate * 100);
      const afterSwapPct =
        cleanLockAttemptTotal > 0
          ? Math.round((cleanLockAttemptSwaps / cleanLockAttemptTotal) * 100)
          : Math.max(0, Math.round(beforeSwapPct * 0.25));
      const beforeGapMs = Math.max(
        1,
        Math.round(skill.baseline.effectiveCostMs * 0.35),
      );
      const afterGapMs =
        cleanLockGapCount > 0
          ? Math.round(cleanLockGapSumMs / cleanLockGapCount)
          : Math.max(20, beforeGapMs + 21);

      setPayoff({
        feature: skill.feature,
        beforeSwapPct,
        afterSwapPct,
        beforeGapMs,
        afterGapMs,
        label: `${skill.feature} swaps ${beforeSwapPct}% → ${afterSwapPct}% · gap ${beforeGapMs}ms → ${afterGapMs}ms`,
      });

      updateSkillInState(key, skill.id, (entry) =>
        advancePractice(
          entry,
          { type: "clean_lock", cleanHits: hits, bursts: nextBursts },
          now,
        ),
      );
      setPhase("blend");
      setBlendRunsCompleted(0);
      setPreviewCollapsed(true);
    }
    return;
  }

  if (currentPhase === "blend") {
    const nextBlend = blendRunsCompleted() + 1;
    setBlendRunsCompleted(nextBlend);
    if (nextBlend >= BLEND_TARGET_RUNS) {
      updateSkillInState(
        key,
        skill.id,
        (entry) => advancePractice(entry, { type: "blend_done" }, now),
        now,
      );
      setPayoff(null);
      const next = pickNextActiveSkill(getSkillsForGoal(key));
      if (next !== null) {
        enterCleanLockFor(key, next, now);
      } else {
        setActiveSkillId(null);
        setPhase("idle");
        setPreviewCollapsed(true);
      }
    }
  }
}

/**
 * Feeds natural Test-mode (`source: "free"`) observations into consolidating &
 * mastered skills (and their controls). Only shows a quiet non-blocking chip
 * when a consolidating skill proves Mastered during Test mode.
 */
export function recordTestModeColdChecks(
  observations: Readonly<
    Record<
      string,
      {
        effectiveCostMs: number;
        errorRate: number;
        n: number;
        frequencyShare: number;
        trimmedWpm: number | null;
      }
    >
  >,
  now = Date.now(),
): MasteredChip | null {
  const key = goalKey();
  let newlyMastered: MasteredChip | null = null;

  for (const [feature, obs] of Object.entries(observations)) {
    const existing = getSkillsForGoal(key).find((s) => s.feature === feature);
    if (existing === undefined) continue;
    const prevStage = existing.stage;
    const updated = updateSkillInState(key, existing.id, (entry) =>
      recordColdReps(entry, { ...obs, source: "free" }, now),
    );
    if (
      updated !== null &&
      existing.arm === "treated" &&
      prevStage === "consolidating" &&
      updated.stage === "mastered"
    ) {
      newlyMastered = {
        feature: updated.feature,
        netWpmDelta: updated.netWpmDelta,
        goalKey: key,
      };
      setMasteredChip(newlyMastered);
    }
  }

  return newlyMastered;
}

/** 1-click user finger override persisted to trainingState.ts. */
export function setFingerOverride(code: string, finger: FingerId): void {
  updateTrainingState((state) => ({
    ...state,
    fingerOverrides: {
      ...state.fingerOverrides,
      [code]: finger,
    },
  }));
}

/** Builds a PersonalFingerModel using the user's persisted fingerOverrides. */
export function getPersonalFingerModel(): PersonalFingerModel {
  const overrides = getTrainingState().fingerOverrides;
  return buildPersonalFingerModel({
    codePairs: latestCodePairs,
    userExhibitsRollover: exhibitsRollover(latestCodePairs),
    userOverrides: overrides,
  });
}

/**
 * Returns 4–6 local ANSI key codes centered around `feature` for the compact
 * DidVsShouldPreview keyboard cluster SVG.
 */
export function buildLocalClusterCodes(feature: string): string[] {
  const active: string[] = [];
  for (const ch of feature) {
    const code = charToCode(ch);
    if (code !== null && !active.includes(code)) active.push(code);
  }
  const codes: string[] = [...active];
  for (const code of active) {
    const neighbors = CLUSTER_NEIGHBORS[code] ?? [];
    for (const n of neighbors) {
      if (codes.length >= 6) break;
      if (!codes.includes(n)) codes.push(n);
    }
  }
  if (codes.length < 4) {
    for (const fallback of ["KeyD", "KeyF", "KeyJ", "KeyK"]) {
      if (codes.length >= 4) break;
      if (!codes.includes(fallback)) codes.push(fallback);
    }
  }
  return codes.slice(0, 6);
}

/** Computes instant 0ms DID-vs-SHOULD preview data for the active Clean Lock skill. */
export function getDidVsShouldData(): DidVsShouldData | null {
  const skill = getActiveSkill();
  if (skill === null) return null;

  const activeCodes = Array.from(skill.feature)
    .map(charToCode)
    .filter((c): c is string => c !== null);
  const clusterCodes = buildLocalClusterCodes(skill.feature);
  const fingerModel = getPersonalFingerModel();
  const canShowFingerBadges =
    activeCodes.length > 0 &&
    activeCodes.every((code) => {
      const est = fingerModel.keys[code];
      return est !== undefined && est.confidence >= PRESCRIBE_MIN_CONFIDENCE;
    });

  const baseCost = Math.max(40, Math.round(skill.baseline.effectiveCostMs));
  const didGapMs = Math.max(8, Math.round(baseCost * 0.16));
  const shouldGapMs = Math.max(24, Math.round(baseCost * 0.42));
  const didSwapPct = Math.round(skill.baseline.errorRate * 100);
  const shouldSwapPct = Math.max(0, Math.round(didSwapPct * 0.2));
  const cleanOutOfTen = Math.max(
    2,
    Math.min(9, Math.round((1 - skill.baseline.errorRate) * 10)),
  );

  const k1 = activeCodes[0] ?? "KeyL";
  const k2 = activeCodes[1] ?? "KeyD";

  const isRoll = skill.recipe === "roll_experiment";
  const didBars: TimingBar[] = [
    {
      code: k1,
      label: codeToLabel(k1),
      startMs: 0,
      holdMs: 78,
      overlapMs: 0,
      isError: skill.cause === "order_error",
    },
    {
      code: k2,
      label: codeToLabel(k2),
      startMs: isRoll ? 96 : Math.max(12, didGapMs),
      holdMs: 74,
      overlapMs: isRoll ? -18 : Math.max(0, 78 - didGapMs),
      isError: skill.cause === "order_error",
    },
  ];

  const shouldBars: TimingBar[] = [
    {
      code: k1,
      label: codeToLabel(k1),
      startMs: 0,
      holdMs: 72,
      overlapMs: 0,
      isError: false,
    },
    {
      code: k2,
      label: codeToLabel(k2),
      startMs: isRoll ? 52 : shouldGapMs,
      holdMs: 72,
      overlapMs: isRoll ? 20 : Math.max(0, 72 - shouldGapMs),
      isError: false,
    },
  ];

  return {
    feature: skill.feature,
    cause: skill.cause,
    recipe: skill.recipe,
    clusterCodes,
    activeCodes,
    cleanRateText: `you already do this ${cleanOutOfTen} in 10`,
    didBars,
    shouldBars,
    fingerModel,
    canShowFingerBadges,
    didSwapPct,
    shouldSwapPct,
    didGapMs,
    shouldGapMs,
  };
}

/** Test-only reset helper for deterministic Vitest runs. */
export function resetTrainSessionForTesting(
  initialMode: LandingMode = "train",
): void {
  setLandingModeSignal(initialMode);
  writeLandingMode(initialMode);
  setPhase("idle");
  setGoalKey(DEFAULT_TRAIN_GOAL_KEY);
  setActiveSkillId(null);
  setColdCheck(null);
  setColdCheckRunIndex(0);
  setPayoff(null);
  setMasteredChip(null);
  setPreviewCollapsed(false);
  setSessionInitialized(false);
  resetCleanLockCounters();
  latestCodePairs = {};
  latestPollingQuantumMs = null;
  drawCounter = 0;
}

export { CLEAN_LOCK_HITS, CLEAN_LOCK_MAX_BURSTS };
