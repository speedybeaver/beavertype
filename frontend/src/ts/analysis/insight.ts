import {
  align,
  ANSI_KEY_GEOMETRY,
  attribute,
  buildEmpiricalFingerGraph,
  collapseWindowedStats,
  DEFAULT_ADAPTIVE_POLICY,
  DEFAULT_CUTSCENE_MAX_LOGS,
  evaluateInsightTrigger,
  extractCutsceneClip,
  extractWordCutsceneClip,
  resolveKeyLabels,
  SPACE_TOKEN,
  type AdaptivePolicyConfig,
  type AlignedLog,
  type CutsceneClip,
  type EmpiricalFingerGraph,
  type InsightGateState,
  type MotorInsightCandidate,
  type RawLogV1_1,
} from "@monkeytype/analysis";
import { createSignal } from "solid-js";

import { keystrokeCapture } from "./capture";
import { analysisStorage, type AnalysisStorage } from "./storage";

export const INSIGHT_GATE_STORAGE_KEY = "beavertype:insightGate";
export const MAX_SESSION_ALIGNED_LOGS = 30;

type PersistedInsightGate = {
  pauseEnabled: boolean;
  lastShownAt: number | null;
  dismissedFeatures: Record<string, number>;
};

export type InsightEdgeOverlay = {
  fromCode: string;
  toCode: string;
};

export type InsightModalPayload = {
  candidate: MotorInsightCandidate;
  clip: CutsceneClip | null;
  keyLabels: Record<string, string>;
  fingerGraph: EmpiricalFingerGraph | null;
  edges: InsightEdgeOverlay[];
};

export type EvaluatePostTestInsightInput = {
  now?: number;
  isPersonalBest: boolean;
  isHotStreak?: boolean;
  hasPendingMilestone: boolean;
  fingerGraph: EmpiricalFingerGraph | null;
  recentLogs?: readonly AlignedLog[];
  policy?: AdaptivePolicyConfig;
};

export type ResolvePostTestInsightOptions = {
  now?: number;
  isPersonalBest: boolean;
  isHotStreak?: boolean;
  hasPendingMilestone: () => boolean;
  storage?: AnalysisStorage;
  policy?: AdaptivePolicyConfig;
  fingerGraph?: EmpiricalFingerGraph | null;
  keyLabels?: Record<string, string>;
};

const DEFAULT_PERSISTED_GATE: Readonly<PersistedInsightGate> = Object.freeze({
  pauseEnabled: true,
  lastShownAt: null,
  dismissedFeatures: {},
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPersistedGate(): PersistedInsightGate {
  if (typeof window === "undefined") {
    return { ...DEFAULT_PERSISTED_GATE, dismissedFeatures: {} };
  }
  try {
    const raw = window.localStorage?.getItem(INSIGHT_GATE_STORAGE_KEY);
    if (raw === null || raw === undefined || raw === "") {
      return { ...DEFAULT_PERSISTED_GATE, dismissedFeatures: {} };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return { ...DEFAULT_PERSISTED_GATE, dismissedFeatures: {} };
    }
    const pauseEnabled =
      typeof parsed["pauseEnabled"] === "boolean"
        ? parsed["pauseEnabled"]
        : true;
    const lastShownAt =
      typeof parsed["lastShownAt"] === "number" &&
      Number.isFinite(parsed["lastShownAt"])
        ? parsed["lastShownAt"]
        : null;
    const dismissedFeatures: Record<string, number> = {};
    if (isRecord(parsed["dismissedFeatures"])) {
      for (const [k, v] of Object.entries(parsed["dismissedFeatures"])) {
        if (typeof v === "number" && Number.isFinite(v)) {
          dismissedFeatures[k] = v;
        }
      }
    }
    return { pauseEnabled, lastShownAt, dismissedFeatures };
  } catch {
    return { ...DEFAULT_PERSISTED_GATE, dismissedFeatures: {} };
  }
}

function writePersistedGate(state: PersistedInsightGate): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(
      INSIGHT_GATE_STORAGE_KEY,
      JSON.stringify(state),
    );
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

function initialState(): PersistedInsightGate {
  return readPersistedGate();
}

let persistedGate: PersistedInsightGate = initialState();
let shownThisSession = 0;

const [pauseEnabledSignal, setPauseEnabledSignal] = createSignal<boolean>(
  persistedGate.pauseEnabled,
);
const [sessionLogsVersion, setSessionLogsVersion] = createSignal<number>(0);

let sessionAlignedLogs: AlignedLog[] = [];
let sessionRawLogs: RawLogV1_1[] = [];
const seenSessionLogIds = new Set<string>();
let lastSessionActivityAt: number | null = null;

export function hydrateInsightGateFromStorage(): InsightGateState {
  persistedGate = readPersistedGate();
  setPauseEnabledSignal(persistedGate.pauseEnabled);
  return getInsightGateState();
}

export function isInsightPauseEnabled(): boolean {
  return pauseEnabledSignal();
}

export function setInsightPauseEnabled(enabled: boolean): void {
  persistedGate = {
    ...persistedGate,
    pauseEnabled: enabled,
  };
  setPauseEnabledSignal(enabled);
  writePersistedGate(persistedGate);
}

export function getInsightGateState(): InsightGateState {
  return {
    pauseEnabled: pauseEnabledSignal(),
    lastShownAt: persistedGate.lastShownAt,
    shownThisSession,
    dismissedFeatures: { ...persistedGate.dismissedFeatures },
  };
}

export function dismissInsightFeature(
  feature: string,
  now: number = Date.now(),
): void {
  if (feature === "") return;
  persistedGate = {
    ...persistedGate,
    dismissedFeatures: {
      ...persistedGate.dismissedFeatures,
      [feature]: now,
    },
  };
  writePersistedGate(persistedGate);
}

export function recordInsightShown(
  feature: string,
  now: number = Date.now(),
): void {
  shownThisSession += 1;
  persistedGate = {
    ...persistedGate,
    lastShownAt: now,
    dismissedFeatures:
      feature !== ""
        ? {
            ...persistedGate.dismissedFeatures,
            [feature]: now,
          }
        : { ...persistedGate.dismissedFeatures },
  };
  writePersistedGate(persistedGate);
}

function resetSessionRingIfIdle(nowMs: number): void {
  if (
    lastSessionActivityAt !== null &&
    nowMs - lastSessionActivityAt >= DEFAULT_ADAPTIVE_POLICY.sessionIdleMs
  ) {
    sessionAlignedLogs = [];
    sessionRawLogs = [];
    seenSessionLogIds.clear();
    shownThisSession = 0;
  }
}

function pushCapped<T>(arr: T[], item: T, cap: number): void {
  arr.push(item);
  if (arr.length > cap) {
    arr.shift();
  }
}

/**
 * Aligns a newly saved RawLogV1_1 and appends it to the bounded in-memory
 * session ring (capped at MAX_SESSION_ALIGNED_LOGS) so post-test insight
 * evaluation has zero IndexedDB scan lag.
 */
export function recordSessionRawLog(rawLog: RawLogV1_1): AlignedLog | null {
  if (seenSessionLogIds.has(rawLog.logId)) {
    return sessionAlignedLogs.find((log) => log.logId === rawLog.logId) ?? null;
  }
  resetSessionRingIfIdle(rawLog.startedAt);
  let aligned: AlignedLog;
  try {
    aligned = align(rawLog);
  } catch {
    return null;
  }
  seenSessionLogIds.add(rawLog.logId);
  pushCapped(sessionAlignedLogs, aligned, MAX_SESSION_ALIGNED_LOGS);
  pushCapped(sessionRawLogs, rawLog, MAX_SESSION_ALIGNED_LOGS);
  lastSessionActivityAt = rawLog.startedAt;
  setSessionLogsVersion((v) => v + 1);
  return aligned;
}

/** Appends a pre-aligned log directly to the in-memory session ring. */
export function pushSessionAlignedLog(
  alignedLog: AlignedLog,
  startedAt: number = Date.now(),
): void {
  if (seenSessionLogIds.has(alignedLog.logId)) return;
  resetSessionRingIfIdle(startedAt);
  seenSessionLogIds.add(alignedLog.logId);
  pushCapped(sessionAlignedLogs, alignedLog, MAX_SESSION_ALIGNED_LOGS);
  lastSessionActivityAt = startedAt;
  setSessionLogsVersion((v) => v + 1);
}

export function getRecentSessionAlignedLogs(): readonly AlignedLog[] {
  sessionLogsVersion();
  return sessionAlignedLogs.slice();
}

export function getRecentSessionRawLogs(): readonly RawLogV1_1[] {
  sessionLogsVersion();
  return sessionRawLogs.slice();
}

export function getSessionLogsVersion(): number {
  return sessionLogsVersion();
}

/**
 * Conservative hot-streak detector: true when the last 3 completed session runs
 * all have >= 97% accuracy and strictly rising net WPM.
 */
export function computeIsHotStreak(recentLogs: readonly AlignedLog[]): boolean {
  const completed: { wpm: number; accuracy: number }[] = [];
  for (const log of recentLogs) {
    if (log.aborted) continue;
    const { typedChars, correctChars, activeDurationMs } = log.summary;
    if (typedChars <= 0 || activeDurationMs <= 0) continue;
    completed.push({
      wpm: correctChars / 5 / (activeDurationMs / 60_000),
      accuracy: correctChars / typedChars,
    });
  }
  if (completed.length < 3) return false;
  const lastThree = completed.slice(-3);
  const [a, b, c] = lastThree;
  if (a === undefined || b === undefined || c === undefined) return false;
  return (
    a.accuracy >= 0.97 &&
    b.accuracy >= 0.97 &&
    c.accuracy >= 0.97 &&
    a.wpm < b.wpm &&
    b.wpm < c.wpm
  );
}

/**
 * Evaluates whether a rare post-test Motor Insight Popup should fire.
 *
 * Modal Priority Rule: if `hasPendingMilestone` is true, ALWAYS returns null
 * so Milestone Celebration takes strict precedence over Motor Insight Popup.
 */
export function evaluatePostTestInsight(
  input: EvaluatePostTestInsightInput,
): MotorInsightCandidate | null {
  if (input.hasPendingMilestone) {
    return null;
  }
  const recentLogs = input.recentLogs ?? getRecentSessionAlignedLogs();
  const isHotStreak = input.isHotStreak ?? computeIsHotStreak(recentLogs);

  return evaluateInsightTrigger({
    now: input.now ?? Date.now(),
    isPersonalBest: input.isPersonalBest,
    isHotStreak,
    recentSessionLogs: recentLogs,
    fingerGraph: input.fingerGraph,
    gateState: getInsightGateState(),
    policy: input.policy,
  });
}

function parseCollisionCodes(
  feature: string,
): { fromCode: string; toCode: string } | null {
  const parts = feature.split("->");
  if (parts.length !== 2) return null;
  const [fromCode, toCode] = parts;
  if (
    fromCode === undefined ||
    toCode === undefined ||
    fromCode === "" ||
    toCode === ""
  ) {
    return null;
  }
  return { fromCode, toCode };
}

function transitionFeatureFromCodes(
  fromCode: string,
  toCode: string,
  keyLabels: Readonly<Record<string, string>>,
): string {
  const toChar = (code: string): string => {
    const raw = keyLabels[code] ?? ANSI_KEY_GEOMETRY[code]?.defaultLabel ?? "";
    if (raw === " " || raw === SPACE_TOKEN || code === "Space") {
      return SPACE_TOKEN;
    }
    return raw.toLowerCase();
  };
  return `${toChar(fromCode)}${toChar(toCode)}`;
}

function findWordIndexForError(log: RawLogV1_1, word: string): number {
  const words = log.target.split(" ");
  try {
    const aligned = align(log);
    for (let i = aligned.trace.length - 1; i >= 0; i -= 1) {
      const ks = aligned.trace[i];
      if (ks?.error !== null && ks?.wordIndex !== null && ks !== undefined) {
        if (words[ks.wordIndex] === word) {
          return ks.wordIndex;
        }
      }
    }
  } catch {
    // Fall back to target word lookup below.
  }
  return words.indexOf(word);
}

function extractClipFromRawLogs(
  candidate: MotorInsightCandidate,
  rawLogsNewestFirst: readonly RawLogV1_1[],
  fingerGraph: EmpiricalFingerGraph | null,
  keyLabels: Readonly<Record<string, string>>,
): CutsceneClip | null {
  if (rawLogsNewestFirst.length === 0) return null;

  if (candidate.kind === "directional_collision") {
    const codes = parseCollisionCodes(candidate.feature);
    const feature =
      codes !== null
        ? transitionFeatureFromCodes(codes.fromCode, codes.toCode, keyLabels)
        : candidate.feature;
    return extractCutsceneClip(rawLogsNewestFirst, feature, fingerGraph, {
      maxLogsToScan: DEFAULT_CUTSCENE_MAX_LOGS,
    });
  }

  // Prefer the exact source log first so the cutscene matches the diagnosis.
  const ordered =
    candidate.sourceLogId !== undefined
      ? [
          ...rawLogsNewestFirst.filter(
            (l) => l.logId === candidate.sourceLogId,
          ),
          ...rawLogsNewestFirst.filter(
            (l) => l.logId !== candidate.sourceLogId,
          ),
        ]
      : rawLogsNewestFirst;

  if (candidate.word !== undefined && candidate.word !== "") {
    const byWord = extractCutsceneClip(ordered, candidate.word, fingerGraph, {
      maxLogsToScan: DEFAULT_CUTSCENE_MAX_LOGS,
    });
    if (byWord !== null) return byWord;

    const sourceLog = ordered[0];
    if (sourceLog !== undefined) {
      const wordIdx = findWordIndexForError(sourceLog, candidate.word);
      if (wordIdx >= 0) {
        const wordClip = extractWordCutsceneClip(
          sourceLog,
          wordIdx,
          fingerGraph,
        );
        if (wordClip !== null) return wordClip;
      }
    }
  }

  return extractCutsceneClip(ordered, candidate.feature, fingerGraph, {
    maxLogsToScan: DEFAULT_CUTSCENE_MAX_LOGS,
  });
}

/**
 * End-to-end post-test resolver used by `TestResult.tsx`: evaluates trigger
 * gates, enforces Milestone > Insight priority, and extracts the 0.3x cutscene
 * clip from the in-memory session ring (falling back to local storage only for
 * historical directional collisions).
 */
export async function resolvePostTestInsightModal(
  options: ResolvePostTestInsightOptions,
): Promise<InsightModalPayload | null> {
  if (!isInsightPauseEnabled() || options.hasPendingMilestone()) {
    return null;
  }

  const storage = options.storage ?? analysisStorage;
  let fingerGraph = options.fingerGraph ?? null;
  let keyLabels = options.keyLabels ?? {};

  if (options.fingerGraph === undefined || options.keyLabels === undefined) {
    try {
      const stats = await storage.getCachedStats(null);
      if (options.fingerGraph === undefined) {
        const collapsed = collapseWindowedStats(stats);
        const diagnostics = attribute(stats);
        fingerGraph = buildEmpiricalFingerGraph(collapsed.codePairs, {
          diagnostics,
        });
      }
      if (options.keyLabels === undefined) {
        keyLabels = resolveKeyLabels(stats);
      }
    } catch {
      // Proceed with session logs even if cached stats aren't available.
    }
  }

  if (options.hasPendingMilestone()) {
    return null;
  }

  const candidate = evaluatePostTestInsight({
    now: options.now,
    isPersonalBest: options.isPersonalBest,
    isHotStreak: options.isHotStreak,
    hasPendingMilestone: options.hasPendingMilestone(),
    fingerGraph,
    policy: options.policy,
  });
  if (candidate === null) return null;

  const sessionNewestFirst = getRecentSessionRawLogs().slice().reverse();
  let clip = extractClipFromRawLogs(
    candidate,
    sessionNewestFirst,
    fingerGraph,
    keyLabels,
  );

  if (clip === null) {
    try {
      const { logs } = await storage.listLogs({
        offset: 0,
        limit: DEFAULT_CUTSCENE_MAX_LOGS,
      });
      clip = extractClipFromRawLogs(candidate, logs, fingerGraph, keyLabels);
    } catch {
      clip = null;
    }
  }

  if (options.hasPendingMilestone()) {
    return null;
  }

  const edges: InsightEdgeOverlay[] = [];
  if (candidate.kind === "directional_collision") {
    const codes = parseCollisionCodes(candidate.feature);
    if (codes !== null) {
      edges.push(codes);
    }
  }

  return {
    candidate,
    clip,
    keyLabels,
    fingerGraph,
    edges,
  };
}

let captureListenerInstalled = false;

export function ensureInsightCaptureListener(): void {
  if (captureListenerInstalled) return;
  captureListenerInstalled = true;
  keystrokeCapture.addOnLogSavedListener((log) => {
    recordSessionRawLog(log);
  });
}

ensureInsightCaptureListener();

export function resetInsightStateForTesting(): void {
  shownThisSession = 0;
  sessionAlignedLogs = [];
  sessionRawLogs = [];
  seenSessionLogIds.clear();
  lastSessionActivityAt = null;
  persistedGate = { ...DEFAULT_PERSISTED_GATE, dismissedFeatures: {} };
  setPauseEnabledSignal(true);
  setSessionLogsVersion((v) => v + 1);
  if (typeof window !== "undefined") {
    try {
      window.localStorage?.removeItem(INSIGHT_GATE_STORAGE_KEY);
    } catch {
      // Ignore storage errors in tests.
    }
  }
}
