import {
  attribute,
  buildWordlistIndex,
  createWordPicker,
  DEFAULT_ADAPTIVE_POLICY,
  evaluateMilestones,
  INITIAL_ADAPTIVE_SESSION,
  makeGoalKey,
  onTestAborted,
  onTestCompleted,
  resolveSession,
  toAdaptiveTestMeta,
  type AdaptiveKind,
  type AdaptiveLock,
  type AdaptivePolicyConfig,
  type AdaptiveSessionState,
  type AdaptiveTarget,
  type AdaptiveTestMeta,
  type ConfidenceLevel,
  type GoalSpec,
  type Milestone,
  type MilestoneBaseline,
  type OverallDiagnostics,
  type RawLogV1_1,
  type Rng,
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

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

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
  getSessionState: () => AdaptiveSessionState;
  getActiveLock: () => AdaptiveLock | null;
  getActiveAdaptiveMeta: () => AdaptiveTestMeta | undefined;
  getActiveAdaptiveKind: () => AdaptiveKind | undefined;
  getLastRun: () => LastAdaptiveRunInfo | null;
  getActiveMilestone: () => ResultMilestoneBanner | null;
  clearActiveMilestone: () => void;
  getShownMilestonesThisSession: () => number;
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

  const readInitialEnabled = (): boolean =>
    safeGetItem(localStore, ADAPTIVE_ENABLED_STORAGE_KEY) === "true";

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
  }

  async function refreshDiagnosticsForGoal(
    goal: GoalSpec,
    words?: readonly string[],
  ): Promise<OverallDiagnostics> {
    const goalKey = makeGoalKey({
      goalId: goal.id,
      mode: goal.mode,
      mode2: goal.mode2,
      language: goal.language,
    });

    const existing = inflightRefreshes.get(goalKey);
    if (existing !== undefined) {
      return existing;
    }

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
      diagnosticsCache.set(goalKey, diag);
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
    const goalKey = makeGoalKey({
      goalId: goal.id,
      mode: goal.mode,
      mode2: goal.mode2,
      language: goal.language,
    });

    // Zero-jank guarantee: NEVER run align() or attribute() on test start / Tab restart.
    const cachedDiag = diagnosticsCache.get(goalKey);
    if (cachedDiag === undefined) {
      void refreshDiagnosticsForGoal(goal, input.words).catch(() => undefined);
    }
    const diagnostics = cachedDiag ?? EMPTY_DIAGNOSTICS;

    const now = nowFn();
    const { state, lock } = resolveSession(sessionStateSignal(), {
      goalKey,
      now,
      diagnostics,
      index,
      policy,
      rng,
    });
    persistSession(state);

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
    const diag = await refreshDiagnosticsForGoal(log.goal);
    if (log.aborted) {
      return null;
    }

    const goalKey = makeGoalKey({
      goalId: log.goal.id,
      mode: log.goal.mode,
      mode2: log.goal.mode2,
      language: log.goal.language,
    });
    const now = nowFn();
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
    inflightRefreshes.clear();
    safeRemoveItem(localStore, ADAPTIVE_ENABLED_STORAGE_KEY);
    safeRemoveItem(localStore, MILESTONE_BASELINES_STORAGE_KEY);
    safeRemoveItem(localStore, ADAPTIVE_XRAY_OPEN_STORAGE_KEY);
    safeRemoveItem(sessionStore, ADAPTIVE_SESSION_STORAGE_KEY);
    safeRemoveItem(sessionStore, ADAPTIVE_LAST_RUN_STORAGE_KEY);
    setEnabledSignal(false);
    setSessionStateSignal({ ...INITIAL_ADAPTIVE_SESSION });
    setActiveLockSignal(null);
    setLastRunSignal(null);
    setActiveMilestoneSignal(null);
  }

  return {
    isEnabled: enabledSignal,
    setEnabled,
    getSessionState: sessionStateSignal,
    getActiveLock: activeLockSignal,
    getActiveAdaptiveMeta,
    getActiveAdaptiveKind,
    getLastRun: lastRunSignal,
    getActiveMilestone: activeMilestoneSignal,
    clearActiveMilestone,
    getShownMilestonesThisSession: () => shownMilestonesThisSession,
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
