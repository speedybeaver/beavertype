import {
  align,
  type EmpiricalFingerGraph,
  type RawLogV1_1,
} from "@monkeytype/analysis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeIsHotStreak,
  dismissInsightFeature,
  evaluatePostTestInsight,
  getInsightGateState,
  getRecentSessionAlignedLogs,
  hydrateInsightGateFromStorage,
  INSIGHT_GATE_STORAGE_KEY,
  isInsightPauseEnabled,
  MAX_SESSION_ALIGNED_LOGS,
  recordInsightShown,
  recordSessionRawLog,
  resetInsightStateForTesting,
  resolvePostTestInsightModal,
  setInsightPauseEnabled,
} from "../../src/ts/analysis/insight";
import type { AnalysisStorage } from "../../src/ts/analysis/storage";

function makeShouldSlipLog(idx: number, startedAt: number): RawLogV1_1 {
  // Types "sholud" (transpose on l->u / u->l) for target "should"
  return {
    v: "1.1",
    logId: `01JDM9Z6N3K8Q7M4W2P9V1X${String(idx).padStart(3, "0")}`,
    aborted: false,
    startedAt,
    appVersion: "26.43.0",
    clock: "event.timeStamp",
    previewMs: 120,
    platform: "mac",
    settings: {
      stopOnError: "off",
      blindMode: false,
      lazyMode: false,
      emulatedLayout: null,
      source: "free",
    },
    goal: {
      id: "goal_insight",
      mode: "words",
      mode2: 10,
      language: "english",
      layout: "qwerty",
      kind: "peak",
    },
    target: "should",
    events: [
      { t: 0, d: 45, code: "KeyS", key: "s" },
      { t: 60, d: 45, code: "KeyH", key: "h" },
      { t: 120, d: 45, code: "KeyO", key: "o" },
      { t: 180, d: 45, code: "KeyL", key: "l" },
      { t: 230, d: 45, code: "KeyU", key: "u" },
      { t: 295, d: 45, code: "KeyD", key: "d" },
    ],
  };
}

function makeCleanLog(
  idx: number,
  startedAt: number,
  stepMs: number,
): RawLogV1_1 {
  const letters: [string, string][] = [
    ["KeyT", "t"],
    ["KeyH", "h"],
    ["KeyE", "e"],
    ["Space", " "],
    ["KeyC", "c"],
    ["KeyA", "a"],
    ["KeyT", "t"],
  ];
  return {
    v: "1.1",
    logId: `01JDM9Z6N3K8Q7M4W2P9C1X${String(idx).padStart(3, "0")}`,
    aborted: false,
    startedAt,
    appVersion: "26.43.0",
    clock: "event.timeStamp",
    previewMs: 100,
    platform: "mac",
    settings: {
      stopOnError: "off",
      blindMode: false,
      lazyMode: false,
      emulatedLayout: null,
      source: "free",
    },
    goal: {
      id: "goal_insight",
      mode: "words",
      mode2: 10,
      language: "english",
      layout: "qwerty",
      kind: "peak",
    },
    target: "the cat",
    events: letters.map(([code, key], i) => ({
      t: i * stepMs,
      d: 40,
      code,
      key,
    })),
  };
}

const DIRECTIONAL_GRAPH: EmpiricalFingerGraph = {
  cliques: [],
  keyToClique: {},
  collisions: [],
  directionalCollisions: [
    {
      fromCode: "KeyD",
      toCode: "KeyE",
      forwardRolloverRatio: 0,
      reverseRolloverRatio: 0.51,
      forwardFlightMs: 72,
      reverseFlightMs: -14,
      confidence: "high",
      estimatedWpmTax: 0.8,
    },
  ],
};

describe("analysis/insight", () => {
  beforeEach(() => {
    resetInsightStateForTesting();
  });

  afterEach(() => {
    resetInsightStateForTesting();
    vi.restoreAllMocks();
  });

  it("defaults pauseEnabled to true and persists gate state in localStorage", () => {
    expect(isInsightPauseEnabled()).toBe(true);
    expect(getInsightGateState()).toEqual({
      pauseEnabled: true,
      lastShownAt: null,
      shownThisSession: 0,
      dismissedFeatures: {},
    });

    setInsightPauseEnabled(false);
    expect(isInsightPauseEnabled()).toBe(false);

    const raw = window.localStorage.getItem(INSIGHT_GATE_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw ?? "{}")).toMatchObject({
      pauseEnabled: false,
      lastShownAt: null,
      dismissedFeatures: {},
    });

    // Re-hydrating from storage preserves persisted toggle state.
    const hydrated = hydrateInsightGateFromStorage();
    expect(hydrated.pauseEnabled).toBe(false);
    expect(isInsightPauseEnabled()).toBe(false);
  });

  it("persists dismissed features and updates lastShownAt + shownThisSession on recordInsightShown", () => {
    const now = 1_700_000_000_000;
    dismissInsightFeature("KeyD->KeyE", now);
    expect(getInsightGateState().dismissedFeatures["KeyD->KeyE"]).toBe(now);

    recordInsightShown("ul", now + 1000);
    const state = getInsightGateState();
    expect(state.lastShownAt).toBe(now + 1000);
    expect(state.shownThisSession).toBe(1);
    expect(state.dismissedFeatures["ul"]).toBe(now + 1000);

    const persisted = JSON.parse(
      window.localStorage.getItem(INSIGHT_GATE_STORAGE_KEY) ?? "{}",
    ) as Record<string, unknown>;
    expect(persisted["lastShownAt"]).toBe(now + 1000);
    expect(persisted["shownThisSession"]).toBeUndefined();
  });

  it("caps the in-memory session AlignedLog ring at 30 runs and deduplicates by logId", () => {
    const base = 1_700_000_000_000;
    for (let i = 0; i < MAX_SESSION_ALIGNED_LOGS + 5; i += 1) {
      recordSessionRawLog(makeCleanLog(i, base + i * 5000, 90));
    }
    // Duplicate logId is ignored.
    recordSessionRawLog(
      makeCleanLog(MAX_SESSION_ALIGNED_LOGS + 4, base + 999_999, 90),
    );

    const logs = getRecentSessionAlignedLogs();
    expect(logs).toHaveLength(MAX_SESSION_ALIGNED_LOGS);
    expect(logs[0]?.logId).toBe("01JDM9Z6N3K8Q7M4W2P9C1X005");
    expect(logs[logs.length - 1]?.logId).toBe("01JDM9Z6N3K8Q7M4W2P9C1X034");
  });

  it("enforces Modal Priority Rule: hasPendingMilestone=true ALWAYS suppresses insight popup", () => {
    const base = 1_700_000_000_000;
    const recentLogs = [
      align(makeShouldSlipLog(1, base)),
      align(makeShouldSlipLog(2, base + 10_000)),
      align(makeShouldSlipLog(3, base + 20_000)),
    ];

    // Without pending milestone, insight fires for repeat error on "should".
    const fired = evaluatePostTestInsight({
      now: base + 30_000,
      isPersonalBest: false,
      isHotStreak: false,
      hasPendingMilestone: false,
      fingerGraph: DIRECTIONAL_GRAPH,
      recentLogs,
    });
    expect(fired).not.toBeNull();
    expect(fired?.kind).toBe("session_repeat_error");
    expect(fired?.word).toBe("should");

    // With pending milestone, ALWAYS suppressed (Milestone Celebration wins!).
    const suppressed = evaluatePostTestInsight({
      now: base + 30_000,
      isPersonalBest: false,
      isHotStreak: false,
      hasPendingMilestone: true,
      fingerGraph: DIRECTIONAL_GRAPH,
      recentLogs,
    });
    expect(suppressed).toBeNull();
  });

  it("suppresses insight on personal best, hot streak, or when 3s insight pause is OFF", () => {
    const base = 1_700_000_000_000;
    const recentLogs = [
      align(makeShouldSlipLog(1, base)),
      align(makeShouldSlipLog(2, base + 10_000)),
      align(makeShouldSlipLog(3, base + 20_000)),
    ];

    expect(
      evaluatePostTestInsight({
        now: base + 30_000,
        isPersonalBest: true,
        isHotStreak: false,
        hasPendingMilestone: false,
        fingerGraph: null,
        recentLogs,
      }),
    ).toBeNull();

    expect(
      evaluatePostTestInsight({
        now: base + 30_000,
        isPersonalBest: false,
        isHotStreak: true,
        hasPendingMilestone: false,
        fingerGraph: null,
        recentLogs,
      }),
    ).toBeNull();

    setInsightPauseEnabled(false);
    expect(
      evaluatePostTestInsight({
        now: base + 30_000,
        isPersonalBest: false,
        isHotStreak: false,
        hasPendingMilestone: false,
        fingerGraph: DIRECTIONAL_GRAPH,
        recentLogs,
      }),
    ).toBeNull();
  });

  it("detects a 3-run clean ascending hot streak conservatively", () => {
    const base = 1_700_000_000_000;
    const rising = [
      align(makeCleanLog(1, base, 140)),
      align(makeCleanLog(2, base + 10_000, 110)),
      align(makeCleanLog(3, base + 20_000, 80)),
    ];
    expect(computeIsHotStreak(rising)).toBe(true);

    const flat = [
      align(makeCleanLog(1, base, 100)),
      align(makeCleanLog(2, base + 10_000, 100)),
      align(makeCleanLog(3, base + 20_000, 100)),
    ];
    expect(computeIsHotStreak(flat)).toBe(false);
  });

  it("resolvePostTestInsightModal uses in-memory session logs with zero IndexedDB listLogs scan and honors hasPendingMilestone", async () => {
    const base = 1_700_000_000_000;
    recordSessionRawLog(makeShouldSlipLog(1, base));
    recordSessionRawLog(makeShouldSlipLog(2, base + 10_000));
    recordSessionRawLog(makeShouldSlipLog(3, base + 20_000));

    const listLogs = vi.fn().mockResolvedValue({ logs: [], total: 0 });
    const fakeStorage = {
      listLogs,
    } as unknown as AnalysisStorage;

    const blocked = await resolvePostTestInsightModal({
      now: base + 30_000,
      isPersonalBest: false,
      isHotStreak: false,
      hasPendingMilestone: () => true,
      storage: fakeStorage,
      fingerGraph: null,
      keyLabels: {},
    });
    expect(blocked).toBeNull();
    expect(listLogs).not.toHaveBeenCalled();

    const payload = await resolvePostTestInsightModal({
      now: base + 30_000,
      isPersonalBest: false,
      isHotStreak: false,
      hasPendingMilestone: () => false,
      storage: fakeStorage,
      fingerGraph: null,
      keyLabels: {
        KeyS: "s",
        KeyH: "h",
        KeyO: "o",
        KeyU: "u",
        KeyL: "l",
        KeyD: "d",
      },
    });
    expect(payload).not.toBeNull();
    expect(payload?.candidate.kind).toBe("session_repeat_error");
    expect(payload?.candidate.word).toBe("should");
    expect(payload?.clip).not.toBeNull();
    expect(payload?.clip?.events.length).toBeGreaterThanOrEqual(2);
    expect(listLogs).not.toHaveBeenCalled();
  });
});
