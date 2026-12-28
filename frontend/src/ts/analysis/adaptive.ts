import {
  align,
  attribute,
  buildWordlistIndex,
  createWordPicker,
  DEFAULT_ADAPTIVE_POLICY,
  evaluateCnsFatigue,
  evaluateGoldilocks,
  evaluateMilestones,
  INITIAL_ADAPTIVE_SESSION,
  makeGoalKey,
  onTestAborted,
  onTestCompleted,
  resolveSession,
  toAdaptiveTestMeta,
  updateTargetEfficacy,
  type AdaptiveKind,
  type AdaptiveLock,
  type AdaptivePolicyConfig,
  type AdaptiveRunRecord,
  type AdaptiveSessionState,
  type AdaptiveTarget,
  type AdaptiveTestMeta,
  type CnsFatigueResult,
  type ConfidenceLevel,
  type GoalSpec,
  type GoldilocksResult,
  type Milestone,
  type MilestoneBaseline,
  type OverallDiagnostics,
  type RawLogV1_1,
  type Rng,
  type TargetEfficacyState,
  type WordlistIndex,
  type WordPicker,
} from "@monkeytype/analysis";
import type { Language } from "@monkeytype/schemas/languages";
import { createSignal } from "solid-js";
import * as JSONData from "../utils/json-data";
import { keystrokeCapture } from "./capture";
import { resolveGoalForCapture, type CaptureTestContext } from "./goals";
import { analysisStorage, type AnalysisStorage } from "./storage";

export const ADAPTIVE_ENABLED_STORAGE_KEY = "beavertype:adaptiveEnabled";
export const ADAPTIVE_SESSION_STORAGE_KEY = "beavertype:adaptiveSession_v1";
export const ADAPTIVE_LAST_RUN_STORAGE_KEY = "beavertype:adaptiveLastRun_v1";
export const MILESTONE_BASELINES_STORAGE_KEY =
  "beavertype:milestoneBaselines_v1";
export const ADAPTIVE_XRAY_OPEN_STORAGE_KEY = "beavertype:adaptiveXRayOpen";
export const REVEAL_TARGET_ON_RESULT_STORAGE_KEY =
  "beavertype:revealTargetOnResult";
/** Suffixed with the goalKey. */
export const TARGET_EFFICACY_STORAGE_PREFIX = "beavertype:targetEfficacy:";
export const SPEED_BANKED_STORAGE_PREFIX = "beavertype:speedBanked:";
// ponytail: newest-first cap so the JSON stays tiny; totalWpmBanked keeps the full sum.
const MAX_SPEED_BANKED_HISTORY = 100;

export type SpeedBankedEntry = {
  id: string;
  transition: string;
  previousCostMs: number;
  currentCostMs: number;
  previousErrorRate?: number;
  currentErrorRate?: number;
  wpmGain: number;
  celebratedAt: number;
};

export type SpeedBankedHistory = {
  totalWpmBanked: number;
  history: SpeedBankedEntry[];
};

/** Recent runs kept per goal: Goldilocks window (15) x 2 kinds, plus trend headroom. */
const MAX_RECENT_RUNS_PER_GOAL = 60;
// ponytail: capped; the early CNS window only needs the session's first 15 runs.
const MAX_SESSION_RUNS = 500;
/** Logs (newest first) scanned once, async, to hydrate run history. */
const HYDRATE_LOG_LIMIT = 300;
const HYDRATE_YIELD_EVERY = 20;

const MAX_CACHED_WORDLIST_INDEXES = 8;

const EMPTY_DIAGNOSTICS: Readonly<OverallDiagnostics> = Object.freeze({
  completedTests: 0,
  abortedTests: 0,
  totalKeystrokes: 0,
  totalTransitions: 0,
  overallRolloverRatio: null,
  meanFlightMs: null,
  medianWpm: null,
  trimmedWpm: null,
  meanPreviewMs: null,
  estimatedPollingQuantumMs: null,
  overallConfidence: "low",
  wordBoundaryShare: 0,
  intraWordShare: 0,
  overallCeilingMs: null,
  classCeilingsMs: {},
  bottlenecks: [],
  wordEndMedianMs: null,
  wordStartMedianMs: null,
});

export type AdaptiveEligibilityInput = {
  mode: string;
  wordsLength?: number;
  isRepeated?: boolean;
  funbox?: string | readonly string[] | null;
};

export type BeginAdaptiveRunInput = CaptureTestContext & {
  words: readonly string[];
  initialCount: number;
  isRepeated?: boolean;
  funbox?: string | readonly string[] | null;
};

export type TargetDiagnosticSnapshot = {
  /** 1-based rank in the goal's bottleneck list when the lock was taken. */
  rank?: number;
  effectiveCostMs: number;
  estimatedWpmGain: number;
  ceilingMs: number;
  slackMs: number;
  confidence: ConfidenceLevel;
  rawN: number;
};

export type LastAdaptiveRunInfo = {
  logId?: string;
  aborted: boolean;
  goalKey: string;
  goal: GoalSpec;
  kind: AdaptiveKind;
  p: number;
  policyVersion: string;
  targets: AdaptiveTarget[];
  targetDiagnostics: Record<string, TargetDiagnosticSnapshot>;
  completedAt: number;
};

export type ResultMilestoneBanner = {
  milestone: Milestone;
  goalKey: string;
  logId: string;
};

/** A finished run (engine record + what the probe-vs-adaptive trend needs). */
export type AdaptiveRunSample = Omit<AdaptiveRunRecord, "kind"> & {
  kind: AdaptiveKind | "free";
  logId: string;
  startedAt: number;
  /** Net WPM (correct chars / 5 over active duration); completed runs only. */
  wpm?: number;
};

export type ColdStartProgress = {
  completedCount: number;
  requiredCount: number;
};

export type LastTestTargetSummary = {
  kind: AdaptiveKind;
  p: number;
  targets: {
    transition: string;
    rank: number | null;
    estimatedWpmGain: number | null;
  }[];
};

type ActiveAdaptiveRun = {
  goalKey: string;
  goal: GoalSpec;
  lock: AdaptiveLock;
  picker: WordPicker;
  initialBuffer: string[];
  bufferIndex: number;
  targetDiagnostics: Record<string, TargetDiagnosticSnapshot>;
  startedAt: number;
};

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> &
  Partial<Pick<Storage, "key" | "length">>;

export type AdaptiveControllerOptions = {
  storage?: AnalysisStorage;
  policy?: AdaptivePolicyConfig;
  now?: () => number;
  rng?: Rng;
  localStorage?: KeyValueStorage | null;
  sessionStorage?: KeyValueStorage | null;
  loadLanguageWords?: (language: string) => Promise<readonly string[] | null>;
};

export type AdaptiveController = {
  isEnabled: () => boolean;
  setEnabled: (enabled: boolean) => void;
  isRevealTargetOnResult: () => boolean;
  setRevealTargetOnResult: (enabled: boolean) => void;
  /** Points the status getters at this context's goal and hydrates run history (async, once). */
  focusGoalForContext: (ctx: CaptureTestContext) => Promise<void>;
  /** Recent runs (oldest -> newest) of the focused goal. */
  getRecentRuns: () => readonly AdaptiveRunSample[];
  /** Current session's runs (oldest -> newest); empty after 30 min idle. */
  getSessionRuns: () => readonly AdaptiveRunSample[];
  getGoldilocksStatus: () => GoldilocksResult;
  getCnsFatigueStatus: () => CnsFatigueResult;
  getColdStartProgress: () => ColdStartProgress;
  getLastTestTargetSummary: () => LastTestTargetSummary | null;
  isCnsNudgeDismissed: () => boolean;
  dismissCnsNudge: () => void;
  getSessionState: () => AdaptiveSessionState;
  getActiveLock: () => AdaptiveLock | null;
  getActiveAdaptiveMeta: () => AdaptiveTestMeta | undefined;
  getActiveAdaptiveKind: () => AdaptiveKind | undefined;
  getLastRun: () => LastAdaptiveRunInfo | null;
  getActiveMilestone: () => ResultMilestoneBanner | null;
  clearActiveMilestone: () => void;
  getShownMilestonesThisSession: () => number;
  /** Reactive. null = summed across every goal with banked speed. */
  getSpeedBankedHistory: (goalKey: string | null) => SpeedBankedHistory;
  getTargetEfficacy: (goalKey: string) => TargetEfficacyState;
  getCachedWordlistIndex: (
    language: string,
    wordCount: number,
  ) => WordlistIndex | undefined;
  getOrBuildWordlistIndex: (
    language: string,
    words: readonly string[],
  ) => WordlistIndex;
  getCachedDiagnostics: (goalKey: string) => OverallDiagnostics | undefined;
  setCachedDiagnostics: (
    goalKey: string,
    diagnostics: OverallDiagnostics,
  ) => void;
  refreshDiagnosticsForContext: (
    ctx: CaptureTestContext,
    words?: readonly string[],
  ) => Promise<OverallDiagnostics>;
  beginTestRun: (input: BeginAdaptiveRunInput) => AdaptiveLock | null;
  hasActivePicker: () => boolean;
  nextWord: () => string | null;
  recordAborted: (logId?: string | null) => void;
  recordCompleted: (logId?: string | null) => void;
  handleLogSaved: (log: RawLogV1_1) => Promise<Milestone | null>;
  clearActiveRun: () => void;
  resetForTesting: () => void;
};

/**
 * Checks whether a test configuration is eligible for invisible adaptive word
 * selection: strictly standard wordlist `words` or `time` modes (not repeated,
 * no word-replacing funbox, non-empty wordlist).
 */
export function isAdaptiveEligible(input: AdaptiveEligibilityInput): boolean {
  if (input.mode !== "words" && input.mode !== "time") {
    return false;
  }
  if (input.isRepeated === true) {
    return false;
  }
  if (input.wordsLength !== undefined && input.wordsLength <= 0) {
    return false;
  }
  if (input.funbox !== undefined && input.funbox !== null) {
    if (typeof input.funbox === "string") {
      if (input.funbox !== "" && input.funbox !== "none") return false;
    } else if (input.funbox.some((f) => f !== "" && f !== "none")) {
      return false;
    }
  }
  return true;
}

function getDefaultLocalStorage(): KeyValueStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function getDefaultSessionStorage(): KeyValueStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function safeGetItem(
  store: KeyValueStorage | null,
  key: string,
): string | null {
  if (store === null) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(
  store: KeyValueStorage | null,
  key: string,
  value: string,
): void {
  if (store === null) return;
  try {
    store.setItem(key, value);
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

function safeRemoveItem(store: KeyValueStorage | null, key: string): void {
  if (store === null) return;
  try {
    store.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAdaptiveLock(raw: unknown): AdaptiveLock | null {
  if (!isRecord(raw)) return null;
  const kind = raw["kind"];
  const p = raw["p"];
  const policyVersion = raw["policyVersion"];
  const targetsRaw = raw["targets"];

  if (kind !== "adaptive" && kind !== "probe") return null;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) {
    return null;
  }
  if (typeof policyVersion !== "string" || policyVersion.length === 0) {
    return null;
  }
  if (!Array.isArray(targetsRaw)) return null;

  const targets: AdaptiveTarget[] = [];
  for (const item of targetsRaw) {
    if (!isRecord(item)) return null;
    const transition = item["transition"];
    const weight = item["weight"];
    if (
      typeof transition !== "string" ||
      transition.length === 0 ||
      typeof weight !== "number" ||
      !Number.isFinite(weight) ||
      weight <= 0
    ) {
      return null;
    }
    targets.push({ transition, weight });
  }

  return { kind, p, policyVersion, targets };
}

function loadSessionState(store: KeyValueStorage | null): AdaptiveSessionState {
  const raw = safeGetItem(store, ADAPTIVE_SESSION_STORAGE_KEY);
  if (raw === null) return { ...INITIAL_ADAPTIVE_SESSION };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...INITIAL_ADAPTIVE_SESSION };
    const goalKey = parsed["goalKey"];
    const lastActivityAt = parsed["lastActivityAt"];
    const lockRaw = parsed["lock"];

    if (goalKey !== null && typeof goalKey !== "string") {
      return { ...INITIAL_ADAPTIVE_SESSION };
    }
    if (
      typeof lastActivityAt !== "number" ||
      !Number.isFinite(lastActivityAt)
    ) {
      return { ...INITIAL_ADAPTIVE_SESSION };
    }
    const lock = lockRaw === null ? null : parseAdaptiveLock(lockRaw);
    if (lockRaw !== null && lock === null) {
      return { ...INITIAL_ADAPTIVE_SESSION };
    }
    const abortStreak = parsed["abortStreak"];
    return {
      goalKey,
      lock,
      lastActivityAt,
      abortStreak:
        typeof abortStreak === "number" && Number.isFinite(abortStreak)
          ? abortStreak
          : 0,
    };
  } catch {
    return { ...INITIAL_ADAPTIVE_SESSION };
  }
}

function loadLastRun(
  store: KeyValueStorage | null,
): LastAdaptiveRunInfo | null {
  const raw = safeGetItem(store, ADAPTIVE_LAST_RUN_STORAGE_KEY);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const lock = parseAdaptiveLock(parsed);
    if (lock === null) return null;
    if (
      typeof parsed["goalKey"] !== "string" ||
      typeof parsed["aborted"] !== "boolean" ||
      typeof parsed["completedAt"] !== "number" ||
      !isRecord(parsed["goal"])
    ) {
      return null;
    }
    const targetDiagnostics: Record<string, TargetDiagnosticSnapshot> = {};
    if (isRecord(parsed["targetDiagnostics"])) {
      for (const [tr, val] of Object.entries(parsed["targetDiagnostics"])) {
        if (
          isRecord(val) &&
          typeof val["effectiveCostMs"] === "number" &&
          typeof val["estimatedWpmGain"] === "number" &&
          typeof val["ceilingMs"] === "number" &&
          typeof val["slackMs"] === "number" &&
          typeof val["rawN"] === "number" &&
          (val["confidence"] === "low" ||
            val["confidence"] === "medium" ||
            val["confidence"] === "high")
        ) {
          targetDiagnostics[tr] = {
            ...(typeof val["rank"] === "number" ? { rank: val["rank"] } : {}),
            effectiveCostMs: val["effectiveCostMs"],
            estimatedWpmGain: val["estimatedWpmGain"],
            ceilingMs: val["ceilingMs"],
            slackMs: val["slackMs"],
            confidence: val["confidence"],
            rawN: val["rawN"],
          };
        }
      }
    }
    return {
      logId: typeof parsed["logId"] === "string" ? parsed["logId"] : undefined,
      aborted: parsed["aborted"],
      goalKey: parsed["goalKey"],
      goal: parsed["goal"] as GoalSpec,
      kind: lock.kind,
      p: lock.p,
      policyVersion: lock.policyVersion,
      targets: lock.targets,
      targetDiagnostics,
      completedAt: parsed["completedAt"],
    };
  } catch {
    return null;
  }
}

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

function loadAllMilestoneBaselines(
  store: KeyValueStorage | null,
): Record<string, MilestoneBaseline> {
  const raw = safeGetItem(store, MILESTONE_BASELINES_STORAGE_KEY);
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const out: Record<string, MilestoneBaseline> = {};
    for (const [goalKey, baselineRaw] of Object.entries(parsed)) {
      if (!isRecord(baselineRaw)) continue;
      const baseline: MilestoneBaseline = {};
      for (const [tr, entry] of Object.entries(baselineRaw)) {
        if (
          isRecord(entry) &&
          typeof entry["effectiveCostMs"] === "number" &&
          Number.isFinite(entry["effectiveCostMs"]) &&
          typeof entry["estimatedWpmGain"] === "number" &&
          Number.isFinite(entry["estimatedWpmGain"]) &&
          typeof entry["rawN"] === "number" &&
          Number.isFinite(entry["rawN"]) &&
          typeof entry["capturedAt"] === "number" &&
          Number.isFinite(entry["capturedAt"])
        ) {
          baseline[tr] = {
            effectiveCostMs: entry["effectiveCostMs"],
            estimatedWpmGain: entry["estimatedWpmGain"],
            rawN: entry["rawN"],
            capturedAt: entry["capturedAt"],
            // Draft 3 optional fields; older entries lack them
            ...(isFiniteNumber(entry["errorRate"])
              ? { errorRate: entry["errorRate"] }
              : {}),
            ...(isFiniteNumber(entry["freqShare"])
              ? { freqShare: entry["freqShare"] }
              : {}),
          };
        }
      }
      out[goalKey] = baseline;
    }
    return out;
  } catch {
    return {};
  }
}

function prefixedKeys(store: KeyValueStorage | null, prefix: string): string[] {
  const out: string[] = [];
  if (store?.key === undefined || store.length === undefined) return out;
  for (let i = 0; i < store.length; i += 1) {
    const k = store.key(i);
    if (k?.startsWith(prefix) === true) out.push(k);
  }
  return out;
}

function parseJsonRecord(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function loadTargetEfficacy(
  store: KeyValueStorage | null,
  goalKey: string,
): TargetEfficacyState {
  const parsed = parseJsonRecord(
    safeGetItem(store, TARGET_EFFICACY_STORAGE_PREFIX + goalKey),
  );
  const out: TargetEfficacyState = {};
  for (const [feature, e] of Object.entries(parsed ?? {})) {
    if (
      isRecord(e) &&
      isFiniteNumber(e["targetedRuns"]) &&
      isFiniteNumber(e["baselineCostMs"]) &&
      isFiniteNumber(e["latestCostMs"]) &&
      (e["status"] === "active" || e["status"] === "cooling_down") &&
      (e["cooldownUntilMs"] === null || isFiniteNumber(e["cooldownUntilMs"]))
    ) {
      out[feature] = e as TargetEfficacyState[string];
    }
  }
  return out;
}

function isSpeedBankedEntry(v: unknown): v is SpeedBankedEntry {
  return (
    isRecord(v) &&
    typeof v["id"] === "string" &&
    typeof v["transition"] === "string" &&
    isFiniteNumber(v["previousCostMs"]) &&
    isFiniteNumber(v["currentCostMs"]) &&
    isFiniteNumber(v["wpmGain"]) &&
    isFiniteNumber(v["celebratedAt"])
  );
}

function loadSpeedBanked(
  store: KeyValueStorage | null,
  storageKey: string,
): SpeedBankedHistory {
  const parsed = parseJsonRecord(safeGetItem(store, storageKey));
  if (parsed === null || !isFiniteNumber(parsed["totalWpmBanked"])) {
    return { totalWpmBanked: 0, history: [] };
  }
  const history = Array.isArray(parsed["history"])
    ? parsed["history"].filter(isSpeedBankedEntry)
    : [];
  return { totalWpmBanked: parsed["totalWpmBanked"], history };
}

function snapshotTargetDiagnostics(
  lock: AdaptiveLock,
  diagnostics: OverallDiagnostics,
): Record<string, TargetDiagnosticSnapshot> {
  const out: Record<string, TargetDiagnosticSnapshot> = {};
  if (lock.targets.length === 0) return out;
  const byTransition = new Map(
    diagnostics.bottlenecks.map((b) => [b.transition, b]),
  );
  for (const target of lock.targets) {
    const item = byTransition.get(target.transition);
    if (item !== undefined) {
      out[target.transition] = {
        rank: diagnostics.bottlenecks.indexOf(item) + 1,
        effectiveCostMs: item.effectiveCostMs,
        estimatedWpmGain: item.estimatedWpmGain,
        ceilingMs: item.ceilingMs,
        slackMs: item.slackMs,
        confidence: item.confidence,
        rawN: item.rawN,
      };
    }
  }
  return out;
}

export function goalKeyOf(goal: GoalSpec): string {
  return makeGoalKey({
    goalId: goal.id,
    mode: goal.mode,
    mode2: goal.mode2,
    language: goal.language,
  });
}

/** Per-run accuracy / IKI / WPM for Goldilocks, CNS fatigue and the trend view. */
export function toRunSample(log: RawLogV1_1): AdaptiveRunSample {
  const base: AdaptiveRunSample = {
    kind: log.adaptive?.kind ?? "free",
    aborted: log.aborted,
    logId: log.logId,
    startedAt: log.startedAt,
  };
  if (log.aborted) return base;
  try {
    const { typedChars, correctChars, activeDurationMs } = align(log).summary;
    if (typedChars === 0 || activeDurationMs <= 0) return base;
    return {
      ...base,
      accuracy: correctChars / typedChars,
      meanIkiMs: activeDurationMs / Math.max(1, typedChars - 1),
      wpm: correctChars / 5 / (activeDurationMs / 60_000),
    };
  } catch {
    return base;
  }
}

function engineRuns(runs: readonly AdaptiveRunSample[]): AdaptiveRunRecord[] {
  // ponytail: "free" runs (engine off / ineligible) are not engine evidence.
  return runs.filter(
    (r): r is AdaptiveRunSample & { kind: AdaptiveKind } => r.kind !== "free",
  );
}

function pushCapped<T>(arr: T[], item: T, cap: number): void {
  arr.push(item);
  if (arr.length > cap) arr.shift();
}

async function yieldToMain(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function wordlistCacheKey(language: string, wordCount: number): string {
  return `${language}:${wordCount}`;
}

async function defaultLoadLanguageWords(
  language: string,
): Promise<readonly string[] | null> {
  try {
    const loaded = await JSONData.getLanguage(language as Language);
    return loaded.words;
  } catch {
    return null;
  }
}

export function createAdaptiveController(
  options: AdaptiveControllerOptions = {},
): AdaptiveController {
  const storage = options.storage ?? analysisStorage;
  const policy = options.policy ?? DEFAULT_ADAPTIVE_POLICY;
  const nowFn = options.now ?? (() => Date.now());
  const rng = options.rng ?? Math.random;
  const localStore =
    options.localStorage !== undefined
      ? options.localStorage
      : getDefaultLocalStorage();
  const sessionStore =
    options.sessionStorage !== undefined
      ? options.sessionStorage
      : getDefaultSessionStorage();
  const loadLanguageWords =
    options.loadLanguageWords ?? defaultLoadLanguageWords;

  // Default OFF; only an explicit "true" opts in (legacy/experimental toggle).
  const readInitialEnabled = (): boolean =>
    safeGetItem(localStore, ADAPTIVE_ENABLED_STORAGE_KEY) === "true";
  const readInitialReveal = (): boolean =>
    safeGetItem(localStore, REVEAL_TARGET_ON_RESULT_STORAGE_KEY) === "true";

  const [enabledSignal, setEnabledSignal] =
    createSignal<boolean>(readInitialEnabled());
  const [sessionStateSignal, setSessionStateSignal] =
    createSignal<AdaptiveSessionState>(loadSessionState(sessionStore));
  const [activeLockSignal, setActiveLockSignal] =
    createSignal<AdaptiveLock | null>(null);
  const [lastRunSignal, setLastRunSignal] =
    createSignal<LastAdaptiveRunInfo | null>(loadLastRun(sessionStore));
  const [activeMilestoneSignal, setActiveMilestoneSignal] =
    createSignal<ResultMilestoneBanner | null>(null);
  const [revealSignal, setRevealSignal] =
    createSignal<boolean>(readInitialReveal());
  const [focusedGoalKey, setFocusedGoalKey] = createSignal<string | null>(null);
  /** Bumped whenever run history or cached diagnostics change (arrays mutate in place). */
  const [runsVersion, setRunsVersion] = createSignal(0);
  const bumpRuns = (): void => {
    setRunsVersion((v) => v + 1);
  };
  const [cnsDismissed, setCnsDismissed] = createSignal(false);
  const [speedBankedVersion, setSpeedBankedVersion] = createSignal(0);
  /** Parsed once per goal; localStorage is the source of truth across reloads. */
  const efficacyByGoal = new Map<string, TargetEfficacyState>();

  function getTargetEfficacy(goalKey: string): TargetEfficacyState {
    let state = efficacyByGoal.get(goalKey);
    if (state === undefined) {
      state = loadTargetEfficacy(localStore, goalKey);
      efficacyByGoal.set(goalKey, state);
    }
    return state;
  }

  function persistTargetEfficacy(
    goalKey: string,
    next: TargetEfficacyState,
  ): void {
    efficacyByGoal.set(goalKey, next);
    safeSetItem(
      localStore,
      TARGET_EFFICACY_STORAGE_PREFIX + goalKey,
      JSON.stringify(next),
    );
  }

  function getSpeedBankedHistory(goalKey: string | null): SpeedBankedHistory {
    speedBankedVersion();
    if (goalKey !== null) {
      return loadSpeedBanked(localStore, SPEED_BANKED_STORAGE_PREFIX + goalKey);
    }
    const merged: SpeedBankedHistory = { totalWpmBanked: 0, history: [] };
    for (const k of prefixedKeys(localStore, SPEED_BANKED_STORAGE_PREFIX)) {
      const h = loadSpeedBanked(localStore, k);
      merged.totalWpmBanked += h.totalWpmBanked;
      merged.history.push(...h.history);
    }
    merged.history.sort((a, b) => b.celebratedAt - a.celebratedAt);
    return merged;
  }

  function bankMilestone(
    goalKey: string,
    milestone: Milestone,
    logId: string,
    now: number,
  ): void {
    const key = SPEED_BANKED_STORAGE_PREFIX + goalKey;
    const prev = loadSpeedBanked(localStore, key);
    const entry: SpeedBankedEntry = {
      id: `${logId}:${milestone.transition}`,
      transition: milestone.transition,
      previousCostMs: milestone.previousCostMs,
      currentCostMs: milestone.currentCostMs,
      ...(milestone.previousErrorRate !== undefined
        ? { previousErrorRate: milestone.previousErrorRate }
        : {}),
      ...(milestone.currentErrorRate !== undefined
        ? { currentErrorRate: milestone.currentErrorRate }
        : {}),
      wpmGain: milestone.wpmGain,
      celebratedAt: now,
    };
    const next: SpeedBankedHistory = {
      totalWpmBanked: prev.totalWpmBanked + milestone.wpmGain,
      history: [entry, ...prev.history].slice(0, MAX_SPEED_BANKED_HISTORY),
    };
    safeSetItem(localStore, key, JSON.stringify(next));
    setSpeedBankedVersion((v) => v + 1);
  }

  const runsByGoal = new Map<string, AdaptiveRunSample[]>();
  let sessionRuns: AdaptiveRunSample[] = [];
  const seenLogIds = new Set<string>();
  let hydration: Promise<void> | null = null;

  let activeRun: ActiveAdaptiveRun | null = null;
  let shownMilestonesThisSession = 0;

  const wordlistIndexCache = new Map<string, WordlistIndex>();
  const latestWordsByLanguage = new Map<string, readonly string[]>();
  const diagnosticsCache = new Map<string, OverallDiagnostics>();
  const inflightRefreshes = new Map<string, Promise<OverallDiagnostics>>();

  function persistSession(next: AdaptiveSessionState): void {
    setSessionStateSignal(next);
    safeSetItem(
      sessionStore,
      ADAPTIVE_SESSION_STORAGE_KEY,
      JSON.stringify(next),
    );
  }

  function persistLastRun(next: LastAdaptiveRunInfo | null): void {
    setLastRunSignal(next);
    if (next === null) {
      safeRemoveItem(sessionStore, ADAPTIVE_LAST_RUN_STORAGE_KEY);
    } else {
      safeSetItem(
        sessionStore,
        ADAPTIVE_LAST_RUN_STORAGE_KEY,
        JSON.stringify(next),
      );
    }
  }

  function getOrBuildWordlistIndex(
    language: string,
    words: readonly string[],
  ): WordlistIndex {
    const key = wordlistCacheKey(language, words.length);
    const cached = wordlistIndexCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    if (wordlistIndexCache.size >= MAX_CACHED_WORDLIST_INDEXES) {
      const oldestKey = wordlistIndexCache.keys().next().value;
      if (oldestKey !== undefined) {
        wordlistIndexCache.delete(oldestKey);
      }
    }
    const built = buildWordlistIndex(words);
    wordlistIndexCache.set(key, built);
    latestWordsByLanguage.set(language, words);
    return built;
  }

  function getCachedWordlistIndex(
    language: string,
    wordCount: number,
  ): WordlistIndex | undefined {
    return wordlistIndexCache.get(wordlistCacheKey(language, wordCount));
  }

  function getCachedDiagnostics(
    goalKey: string,
  ): OverallDiagnostics | undefined {
    return diagnosticsCache.get(goalKey);
  }

  function setCachedDiagnostics(
    goalKey: string,
    diagnostics: OverallDiagnostics,
  ): void {
    diagnosticsCache.set(goalKey, diagnostics);
    bumpRuns();
  }

  function appendSessionRun(sample: AdaptiveRunSample): void {
    const last = sessionRuns[sessionRuns.length - 1];
    if (
      last !== undefined &&
      sample.startedAt - last.startedAt >= policy.sessionIdleMs
    ) {
      sessionRuns = [];
      setCnsDismissed(false);
    }
    pushCapped(sessionRuns, sample, MAX_SESSION_RUNS);
  }

  /** O(1) append of one finished run (deduped by logId). */
  function appendRun(goalKey: string, sample: AdaptiveRunSample): void {
    if (seenLogIds.has(sample.logId)) return;
    seenLogIds.add(sample.logId);
    let ring = runsByGoal.get(goalKey);
    if (ring === undefined) {
      ring = [];
      runsByGoal.set(goalKey, ring);
    }
    pushCapped(ring, sample, MAX_RECENT_RUNS_PER_GOAL);
    appendSessionRun(sample);
    bumpRuns();
  }

  /**
   * One async pass over local logs (never on the Tab path): seeds every goal's
   * ring and the current session, keeping runs appended while it was running.
   */
  async function ensureHydrated(): Promise<void> {
    hydration ??= (async (): Promise<void> => {
      const { logs } = await storage.listLogs({ limit: HYDRATE_LOG_LIMIT });
      const byGoal = new Map<string, AdaptiveRunSample[]>();
      const session: AdaptiveRunSample[] = [];
      let sessionOpen = true;
      let sessionCursor = nowFn();
      // Newest first.
      for (let i = 0; i < logs.length; i += 1) {
        const log = logs[i];
        if (log === undefined || seenLogIds.has(log.logId)) continue;
        if (i > 0 && i % HYDRATE_YIELD_EVERY === 0) await yieldToMain();
        const key = goalKeyOf(log.goal);
        let list = byGoal.get(key);
        if (list === undefined) {
          list = [];
          byGoal.set(key, list);
        }
        const needGoal = list.length < MAX_RECENT_RUNS_PER_GOAL;
        sessionOpen &&=
          sessionCursor - log.startedAt < policy.sessionIdleMs &&
          session.length < MAX_SESSION_RUNS;
        if (!needGoal && !sessionOpen) continue;
        const sample = toRunSample(log);
        if (needGoal) list.push(sample);
        if (sessionOpen) {
          session.push(sample);
          sessionCursor = log.startedAt;
        }
      }
      for (const [key, older] of byGoal) {
        const merged = [...older.reverse(), ...(runsByGoal.get(key) ?? [])];
        for (const r of merged) seenLogIds.add(r.logId);
        runsByGoal.set(key, merged.slice(-MAX_RECENT_RUNS_PER_GOAL));
      }
      sessionRuns = [...session.reverse(), ...sessionRuns].slice(
        -MAX_SESSION_RUNS,
      );
      bumpRuns();
    })().catch((err: unknown) => {
      hydration = null;
      console.error("Failed to hydrate adaptive run history", err);
    });
    await hydration;
  }

  /** Session runs, or none once the session idled out. */
  function currentSessionRuns(): AdaptiveRunSample[] {
    const last = sessionRuns[sessionRuns.length - 1];
    if (last === undefined) return sessionRuns;
    return nowFn() - last.startedAt >= policy.sessionIdleMs ? [] : sessionRuns;
  }

  function focusedRing(): AdaptiveRunSample[] {
    runsVersion();
    const key = focusedGoalKey();
    return key === null ? [] : (runsByGoal.get(key) ?? []);
  }

  async function focusGoalForContext(ctx: CaptureTestContext): Promise<void> {
    setFocusedGoalKey(goalKeyOf(resolveGoalForCapture(ctx)));
    await ensureHydrated();
  }

  function getGoldilocksStatus(): GoldilocksResult {
    return evaluateGoldilocks(engineRuns(focusedRing()), policy);
  }

  function getCnsFatigueStatus(): CnsFatigueResult {
    runsVersion();
    return evaluateCnsFatigue(engineRuns(currentSessionRuns()), policy);
  }

  function getColdStartProgress(): ColdStartProgress {
    const ring = focusedRing();
    const key = focusedGoalKey();
    const diag = key === null ? undefined : diagnosticsCache.get(key);
    return {
      completedCount:
        diag?.completedTests ?? ring.filter((r) => !r.aborted).length,
      requiredCount: policy.coldStartCompletedTests,
    };
  }

  function getLastTestTargetSummary(): LastTestTargetSummary | null {
    const run = lastRunSignal();
    if (run === null) return null;
    return {
      kind: run.kind,
      p: run.p,
      targets: run.targets.map((t) => {
        const snap = run.targetDiagnostics[t.transition];
        return {
          transition: t.transition,
          rank: snap?.rank ?? null,
          estimatedWpmGain: snap?.estimatedWpmGain ?? null,
        };
      }),
    };
  }

  function setRevealTargetOnResult(enabled: boolean): void {
    setRevealSignal(enabled);
    safeSetItem(
      localStore,
      REVEAL_TARGET_ON_RESULT_STORAGE_KEY,
      enabled ? "true" : "false",
    );
  }

  async function refreshDiagnosticsForGoal(
    goal: GoalSpec,
    words?: readonly string[],
  ): Promise<OverallDiagnostics> {
    const goalKey = goalKeyOf(goal);

    const existing = inflightRefreshes.get(goalKey);
    if (existing !== undefined) {
      return existing;
    }

    void ensureHydrated();
    const work = (async (): Promise<OverallDiagnostics> => {
      const [stats, loadedWords] = await Promise.all([
        storage.getCachedStats(goal.id ?? null),
        words !== undefined
          ? Promise.resolve(words)
          : (latestWordsByLanguage.get(goal.language) ??
            loadLanguageWords(goal.language)),
      ]);
      const wordlist =
        loadedWords !== null && loadedWords !== undefined
          ? [...loadedWords]
          : undefined;
      const diag = attribute(stats, goal, { wordlist });
      setCachedDiagnostics(goalKey, diag);
      return diag;
    })().finally(() => {
      inflightRefreshes.delete(goalKey);
    });

    inflightRefreshes.set(goalKey, work);
    return work;
  }

  async function refreshDiagnosticsForContext(
    ctx: CaptureTestContext,
    words?: readonly string[],
  ): Promise<OverallDiagnostics> {
    const goal = resolveGoalForCapture(ctx);
    return refreshDiagnosticsForGoal(goal, words);
  }

  function setEnabled(enabled: boolean): void {
    setEnabledSignal(enabled);
    safeSetItem(
      localStore,
      ADAPTIVE_ENABLED_STORAGE_KEY,
      enabled ? "true" : "false",
    );
    if (!enabled) {
      activeRun = null;
      setActiveLockSignal(null);
    }
  }

  function clearActiveRun(): void {
    activeRun = null;
    setActiveLockSignal(null);
  }

  function clearActiveMilestone(): void {
    setActiveMilestoneSignal(null);
  }

  function beginTestRun(input: BeginAdaptiveRunInput): AdaptiveLock | null {
    clearActiveMilestone();

    if (
      !enabledSignal() ||
      !isAdaptiveEligible({
        mode: input.mode,
        wordsLength: input.words.length,
        isRepeated: input.isRepeated,
        funbox: input.funbox,
      })
    ) {
      clearActiveRun();
      return null;
    }

    const index = getOrBuildWordlistIndex(input.language, input.words);
    if (index.byLength.size === 0) {
      clearActiveRun();
      return null;
    }

    const goal = resolveGoalForCapture(input);
    const goalKey = goalKeyOf(goal);

    // Zero-jank guarantee: NEVER run align() or attribute() on test start / Tab restart.
    const cachedDiag = diagnosticsCache.get(goalKey);
    if (cachedDiag === undefined) {
      void refreshDiagnosticsForGoal(goal, input.words).catch(() => undefined);
    }
    const diagnostics = cachedDiag ?? EMPTY_DIAGNOSTICS;

    const now = nowFn();
    // In-memory rings only: no IndexedDB on Tab restart.
    const { state, lock } = resolveSession(sessionStateSignal(), {
      goalKey,
      now,
      diagnostics,
      index,
      policy,
      rng,
      recentRuns: engineRuns(runsByGoal.get(goalKey) ?? []),
      sessionRuns: engineRuns(currentSessionRuns()),
      targetEfficacy: getTargetEfficacy(goalKey),
    });
    persistSession(state);
    setFocusedGoalKey(goalKey);

    // Always create a fresh WordPicker so Tab restarts re-sample fresh words
    // while keeping (kind, targets, p) locked.
    const picker = createWordPicker({
      index,
      p: lock.p,
      targets: lock.targets,
      antiRepeatWindow: policy.antiRepeatWindow,
      rng,
    });

    const initialCount = Math.max(0, Math.floor(input.initialCount));
    const initialBuffer = initialCount > 0 ? picker.pickText(initialCount) : [];

    activeRun = {
      goalKey,
      goal,
      lock,
      picker,
      initialBuffer,
      bufferIndex: 0,
      targetDiagnostics: snapshotTargetDiagnostics(lock, diagnostics),
      startedAt: now,
    };
    setActiveLockSignal(lock);
    return lock;
  }

  function hasActivePicker(): boolean {
    return activeRun !== null;
  }

  function nextWord(): string | null {
    if (activeRun === null) return null;
    if (activeRun.bufferIndex < activeRun.initialBuffer.length) {
      const buffered = activeRun.initialBuffer[activeRun.bufferIndex];
      activeRun.bufferIndex += 1;
      if (buffered !== undefined) return buffered;
    }
    return activeRun.picker.nextWord();
  }

  function getActiveAdaptiveMeta(): AdaptiveTestMeta | undefined {
    if (!enabledSignal() || activeRun === null) return undefined;
    return toAdaptiveTestMeta(activeRun.lock);
  }

  function getActiveAdaptiveKind(): AdaptiveKind | undefined {
    if (!enabledSignal() || activeRun === null) return undefined;
    return activeRun.lock.kind;
  }

  function recordAborted(logId?: string | null): void {
    const now = nowFn();
    const current = sessionStateSignal();
    if (current.lock !== null) {
      persistSession(onTestAborted(current, now));
    }
    if (activeRun !== null) {
      persistLastRun({
        logId: logId ?? undefined,
        aborted: true,
        goalKey: activeRun.goalKey,
        goal: activeRun.goal,
        kind: activeRun.lock.kind,
        p: activeRun.lock.p,
        policyVersion: activeRun.lock.policyVersion,
        targets: activeRun.lock.targets,
        targetDiagnostics: activeRun.targetDiagnostics,
        completedAt: now,
      });
    }
  }

  function recordCompleted(logId?: string | null): void {
    const now = nowFn();
    const current = sessionStateSignal();
    if (current.lock !== null) {
      persistSession(onTestCompleted(current, now));
    }
    if (activeRun !== null) {
      persistLastRun({
        logId: logId ?? undefined,
        aborted: false,
        goalKey: activeRun.goalKey,
        goal: activeRun.goal,
        kind: activeRun.lock.kind,
        p: activeRun.lock.p,
        policyVersion: activeRun.lock.policyVersion,
        targets: activeRun.lock.targets,
        targetDiagnostics: activeRun.targetDiagnostics,
        completedAt: now,
      });
    }
  }

  async function handleLogSaved(log: RawLogV1_1): Promise<Milestone | null> {
    const goalKey = goalKeyOf(log.goal);
    appendRun(goalKey, toRunSample(log));
    const diag = await refreshDiagnosticsForGoal(log.goal);
    const now = nowFn();

    // Completed or aborted: score this run's targets against fresh diagnostics.
    const targets = log.adaptive?.targets ?? [];
    if (log.adaptive?.kind === "adaptive" && targets.length > 0) {
      persistTargetEfficacy(
        goalKey,
        updateTargetEfficacy(
          getTargetEfficacy(goalKey),
          targets,
          diag,
          now,
          policy,
        ),
      );
    }

    if (log.aborted) {
      return null;
    }

    const allBaselines = loadAllMilestoneBaselines(localStore);
    const currentBaseline = allBaselines[goalKey] ?? {};

    const { milestone, nextBaseline } = evaluateMilestones(
      diag,
      currentBaseline,
      now,
      shownMilestonesThisSession,
      policy,
    );

    allBaselines[goalKey] = nextBaseline;
    safeSetItem(
      localStore,
      MILESTONE_BASELINES_STORAGE_KEY,
      JSON.stringify(allBaselines),
    );

    if (milestone !== null) {
      shownMilestonesThisSession += 1;
      bankMilestone(goalKey, milestone, log.logId, now);
      setActiveMilestoneSignal({
        milestone,
        goalKey,
        logId: log.logId,
      });
    }

    return milestone;
  }

  function resetForTesting(): void {
    activeRun = null;
    shownMilestonesThisSession = 0;
    wordlistIndexCache.clear();
    latestWordsByLanguage.clear();
    diagnosticsCache.clear();
    efficacyByGoal.clear();
    inflightRefreshes.clear();
    runsByGoal.clear();
    sessionRuns = [];
    seenLogIds.clear();
    hydration = null;
    setFocusedGoalKey(null);
    setCnsDismissed(false);
    setRevealSignal(false);
    bumpRuns();
    safeRemoveItem(localStore, ADAPTIVE_ENABLED_STORAGE_KEY);
    safeRemoveItem(localStore, REVEAL_TARGET_ON_RESULT_STORAGE_KEY);
    safeRemoveItem(localStore, MILESTONE_BASELINES_STORAGE_KEY);
    safeRemoveItem(localStore, ADAPTIVE_XRAY_OPEN_STORAGE_KEY);
    for (const k of [
      ...prefixedKeys(localStore, TARGET_EFFICACY_STORAGE_PREFIX),
      ...prefixedKeys(localStore, SPEED_BANKED_STORAGE_PREFIX),
    ]) {
      safeRemoveItem(localStore, k);
    }
    setSpeedBankedVersion((v) => v + 1);
    safeRemoveItem(sessionStore, ADAPTIVE_SESSION_STORAGE_KEY);
    safeRemoveItem(sessionStore, ADAPTIVE_LAST_RUN_STORAGE_KEY);
    setEnabledSignal(true);
    setSessionStateSignal({ ...INITIAL_ADAPTIVE_SESSION });
    setActiveLockSignal(null);
    setLastRunSignal(null);
    setActiveMilestoneSignal(null);
  }

  return {
    isEnabled: enabledSignal,
    setEnabled,
    isRevealTargetOnResult: revealSignal,
    setRevealTargetOnResult,
    focusGoalForContext,
    getRecentRuns: () => focusedRing().slice(),
    getSessionRuns: () => {
      runsVersion();
      return currentSessionRuns().slice();
    },
    getGoldilocksStatus,
    getCnsFatigueStatus,
    getColdStartProgress,
    getLastTestTargetSummary,
    isCnsNudgeDismissed: cnsDismissed,
    dismissCnsNudge: () => setCnsDismissed(true),
    getSessionState: sessionStateSignal,
    getActiveLock: activeLockSignal,
    getActiveAdaptiveMeta,
    getActiveAdaptiveKind,
    getLastRun: lastRunSignal,
    getActiveMilestone: activeMilestoneSignal,
    clearActiveMilestone,
    getShownMilestonesThisSession: () => shownMilestonesThisSession,
    getSpeedBankedHistory,
    getTargetEfficacy,
    getCachedWordlistIndex,
    getOrBuildWordlistIndex,
    getCachedDiagnostics,
    setCachedDiagnostics,
    refreshDiagnosticsForContext,
    beginTestRun,
    hasActivePicker,
    nextWord,
    recordAborted,
    recordCompleted,
    handleLogSaved,
    clearActiveRun,
    resetForTesting,
  };
}

export const adaptiveEngine: AdaptiveController = createAdaptiveController();

/** A milestone celebration is waiting; it outranks the motor-insight popup. */
export function hasPendingMilestone(): boolean {
  return adaptiveEngine.getActiveMilestone() !== null;
}

let adaptiveInitialized = false;

/**
 * Installs app-wide adaptive hooks once at boot:
 * asynchronously refreshes cached OverallDiagnostics and evaluates quiet
 * cross-session milestones after saved logs.
 */
export function initAdaptiveEngine(): void {
  if (adaptiveInitialized) return;
  adaptiveInitialized = true;

  keystrokeCapture.addOnLogSavedListener((log) => {
    void adaptiveEngine.handleLogSaved(log).catch((err: unknown) => {
      console.error(
        "Failed to refresh adaptive diagnostics after log save",
        err,
      );
    });
  });
}
