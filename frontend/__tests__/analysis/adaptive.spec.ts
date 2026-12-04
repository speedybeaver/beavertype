import {
  DEFAULT_ADAPTIVE_POLICY,
  makeGoalKey,
  validateRawLogV1_1,
  type BottleneckItem,
  type OverallDiagnostics,
  type RawLogV1_1,
} from "@monkeytype/analysis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADAPTIVE_ENABLED_STORAGE_KEY,
  ADAPTIVE_SESSION_STORAGE_KEY,
  adaptiveEngine,
  createAdaptiveController,
  isAdaptiveEligible,
  MILESTONE_BASELINES_STORAGE_KEY,
} from "../../src/ts/analysis/adaptive";
import {
  KeystrokeCaptureController,
  type CaptureRunMeta,
} from "../../src/ts/analysis/capture";
import { resetGoalsStoreForTesting } from "../../src/ts/analysis/goals";
import {
  createAnalysisStorage,
  MemoryAnalysisDriver,
} from "../../src/ts/analysis/storage";
import { setConfig } from "../../src/ts/config/setters";
import { setIsRepeated } from "../../src/ts/states/test";
import {
  buildEventLog,
  logTestEvent,
  resetTestEvents,
} from "../../src/ts/test/engine/events/data";
import type { EventLog } from "../../src/ts/test/engine/events/types";
import { buildResultData } from "../../src/ts/test/engine/result-data";
import { takeTestSettings } from "../../src/ts/test/engine/test-settings";
import * as WordsGenerator from "../../src/ts/test/words-generator";

const SAMPLE_WORDS = [
  "the",
  "that",
  "then",
  "this",
  "they",
  "there",
  "their",
  "them",
  "these",
  "those",
  "thing",
  "think",
  "three",
  "other",
  "with",
  "both",
  "path",
  "math",
  "earth",
  "worth",
  "north",
  "south",
  "mouth",
  "month",
  "end",
  "and",
  "hand",
  "land",
  "sand",
  "band",
  "mind",
  "find",
  "kind",
  "wind",
  "word",
  "work",
  "world",
  "would",
  "could",
  "should",
  "time",
  "line",
  "fine",
  "mine",
  "nine",
  "make",
  "take",
  "wake",
  "cake",
  "lake",
  "some",
  "come",
  "home",
  "same",
  "name",
  "game",
  "from",
  "form",
  "more",
  "most",
];

function makeBottleneck(
  overrides: Partial<BottleneckItem> & { transition: string },
): BottleneckItem {
  return {
    isWordBoundary: overrides.transition.includes("␣"),
    biomechanicalClass: "same-finger",
    classificationSource: "geometry",
    rawN: 40,
    weightedN: 40,
    meanIkiMs: 120,
    geometricMeanIkiMs: 118,
    errorRate: 0.04,
    meanRecoveryMs: 250,
    effectiveCostMs: 130,
    ceilingMs: 70,
    slackMs: 60,
    frequencyShare: 0.05,
    rolloverRatio: 0.25,
    meanFlightMs: 60,
    msPerWordSaved: 15,
    estimatedWpmGain: 2.5,
    wpmGainLow: 1.8,
    wpmGainHigh: 3.2,
    confidence: "high",
    ...overrides,
  };
}

function makeDiagnostics(
  overrides?: Partial<OverallDiagnostics>,
): OverallDiagnostics {
  return {
    completedTests: 12,
    abortedTests: 3,
    totalKeystrokes: 2400,
    totalTransitions: 2200,
    overallRolloverRatio: 0.32,
    meanFlightMs: 42,
    medianWpm: 165,
    trimmedWpm: 162,
    meanPreviewMs: 310,
    estimatedPollingQuantumMs: 1,
    overallConfidence: "high",
    wordBoundaryShare: 0.22,
    intraWordShare: 0.78,
    overallCeilingMs: 68,
    classCeilingsMs: {},
    wordEndMedianMs: 74.2,
    wordStartMedianMs: 81.6,
    bottlenecks: [
      makeBottleneck({
        transition: "th",
        effectiveCostMs: 145,
        estimatedWpmGain: 3.2,
      }),
      makeBottleneck({
        transition: "he",
        effectiveCostMs: 132,
        estimatedWpmGain: 2.6,
      }),
      makeBottleneck({
        transition: "nd",
        effectiveCostMs: 125,
        estimatedWpmGain: 1.9,
      }),
    ],
    ...overrides,
  };
}

function createMemoryKvStore(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

function createDeterministicRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeKeyEvent(
  type: "keydown" | "keyup",
  code: string,
  key: string,
  timeStamp: number,
): KeyboardEvent {
  return {
    type,
    code,
    key,
    timeStamp,
    repeat: false,
  } as unknown as KeyboardEvent;
}

function makeCaptureMeta(overrides?: Partial<CaptureRunMeta>): CaptureRunMeta {
  return {
    testContext: {
      mode: "words",
      mode2: 10,
      language: "english",
      punctuation: false,
      numbers: false,
      layout: "default",
    },
    settings: {
      stopOnError: "off",
      blindMode: false,
      lazyMode: false,
      layout: "default",
      source: "free",
    },
    target: "the end now",
    aborted: false,
    ...overrides,
  };
}

describe("analysis/adaptive", () => {
  beforeEach(() => {
    resetGoalsStoreForTesting();
    adaptiveEngine.resetForTesting();
    setIsRepeated(false);
    resetTestEvents();
  });

  afterEach(() => {
    adaptiveEngine.resetForTesting();
    resetGoalsStoreForTesting();
    setIsRepeated(false);
    resetTestEvents();
    vi.restoreAllMocks();
  });

  describe("feature flag default-off behavior", () => {
    it("defaults to OFF and leaves word generation & metadata untouched", () => {
      const localStore = createMemoryKvStore();
      const sessionStore = createMemoryKvStore();
      const controller = createAdaptiveController({
        localStorage: localStore,
        sessionStorage: sessionStore,
      });

      expect(controller.isEnabled()).toBe(false);
      expect(localStore.getItem(ADAPTIVE_ENABLED_STORAGE_KEY)).toBeNull();

      const lock = controller.beginTestRun({
        mode: "words",
        mode2: 10,
        language: "english",
        words: SAMPLE_WORDS,
        initialCount: 10,
      });

      expect(lock).toBeNull();
      expect(controller.hasActivePicker()).toBe(false);
      expect(controller.nextWord()).toBeNull();
      expect(controller.getActiveAdaptiveMeta()).toBeUndefined();
      expect(controller.getActiveAdaptiveKind()).toBeUndefined();
    });

    it("persists enabled flag in localStorage and clears active run when turned off", () => {
      const localStore = createMemoryKvStore();
      const sessionStore = createMemoryKvStore();
      const controller = createAdaptiveController({
        localStorage: localStore,
        sessionStorage: sessionStore,
        rng: () => 0.5,
      });

      controller.setEnabled(true);
      expect(controller.isEnabled()).toBe(true);
      expect(localStore.getItem(ADAPTIVE_ENABLED_STORAGE_KEY)).toBe("true");

      // Reloaded controller reads persisted flag.
      const reloaded = createAdaptiveController({
        localStorage: localStore,
        sessionStorage: sessionStore,
      });
      expect(reloaded.isEnabled()).toBe(true);

      const lock = controller.beginTestRun({
        mode: "words",
        mode2: 10,
        language: "english",
        words: SAMPLE_WORDS,
        initialCount: 10,
      });
      expect(lock).not.toBeNull();
      expect(controller.getActiveAdaptiveMeta()).toBeDefined();

      // Turning off clears active run & metadata immediately.
      controller.setEnabled(false);
      expect(controller.isEnabled()).toBe(false);
      expect(localStore.getItem(ADAPTIVE_ENABLED_STORAGE_KEY)).toBe("false");
      expect(controller.hasActivePicker()).toBe(false);
      expect(controller.getActiveAdaptiveMeta()).toBeUndefined();
      expect(controller.getActiveAdaptiveKind()).toBeUndefined();
    });
  });

  describe("eligibility & fallback to free", () => {
    it("allows only standard words and time modes", () => {
      expect(isAdaptiveEligible({ mode: "words", wordsLength: 200 })).toBe(
        true,
      );
      expect(isAdaptiveEligible({ mode: "time", wordsLength: 200 })).toBe(true);

      expect(isAdaptiveEligible({ mode: "quote", wordsLength: 50 })).toBe(
        false,
      );
      expect(isAdaptiveEligible({ mode: "custom", wordsLength: 50 })).toBe(
        false,
      );
      expect(isAdaptiveEligible({ mode: "zen", wordsLength: 0 })).toBe(false);
      expect(
        isAdaptiveEligible({
          mode: "words",
          wordsLength: 200,
          isRepeated: true,
        }),
      ).toBe(false);
      expect(
        isAdaptiveEligible({
          mode: "words",
          wordsLength: 200,
          funbox: "arrows",
        }),
      ).toBe(false);
      expect(
        isAdaptiveEligible({
          mode: "words",
          wordsLength: 200,
          funbox: ["none", "rAnDoMcAsE"],
        }),
      ).toBe(false);
      expect(
        isAdaptiveEligible({
          mode: "words",
          wordsLength: 200,
          funbox: "none",
        }),
      ).toBe(true);
    });

    it("falls back cleanly to free on quote/custom/zen/repeated modes even when enabled", () => {
      const controller = createAdaptiveController({
        localStorage: createMemoryKvStore(),
        sessionStorage: createMemoryKvStore(),
      });
      controller.setEnabled(true);

      for (const mode of ["quote", "custom", "zen"] as const) {
        const lock = controller.beginTestRun({
          mode,
          mode2: mode,
          language: "english",
          words: mode === "zen" ? [] : SAMPLE_WORDS,
          initialCount: 10,
        });
        expect(lock).toBeNull();
        expect(controller.getActiveAdaptiveMeta()).toBeUndefined();
        expect(controller.getActiveAdaptiveKind()).toBeUndefined();
      }

      const repeatedLock = controller.beginTestRun({
        mode: "words",
        mode2: 10,
        language: "english",
        words: SAMPLE_WORDS,
        initialCount: 10,
        isRepeated: true,
      });
      expect(repeatedLock).toBeNull();
      expect(controller.getActiveAdaptiveMeta()).toBeUndefined();
    });
  });

  describe("sticky session, fresh words on Tab abort, unlock on completion, and caching", () => {
    it("keeps lock across Tab aborts while re-sampling fresh words, then unlocks on completion", () => {
      let now = 1_796_000_000_000;
      const localStore = createMemoryKvStore();
      const sessionStore = createMemoryKvStore();
      const rng = createDeterministicRng(7);
      const storage = createAnalysisStorage(new MemoryAnalysisDriver());
      const getCachedStatsSpy = vi.spyOn(storage, "getCachedStats");

      const controller = createAdaptiveController({
        storage,
        localStorage: localStore,
        sessionStorage: sessionStore,
        now: () => now,
        rng,
        policy: { ...DEFAULT_ADAPTIVE_POLICY, probeCadence: 0 },
      });
      controller.setEnabled(true);

      const ctx = {
        mode: "words",
        mode2: 10,
        language: "english",
        punctuation: false,
        numbers: false,
        layout: "qwerty",
      };

      // Pre-seed cached diagnostics (as if warmed on goal/page load).
      const goalKey = makeGoalKey({
        goalId: undefined,
        mode: ctx.mode,
        mode2: ctx.mode2,
        language: ctx.language,
      });
      // Resolve actual goalKey via first goal (ensureGoalsInitialized seeds default 10w english).
      controller.setCachedDiagnostics(goalKey, makeDiagnostics());
      // Warm diagnostics using the resolved goal key too.
      const run0Lock = controller.beginTestRun({
        ...ctx,
        words: SAMPLE_WORDS,
        initialCount: 10,
      });
      expect(run0Lock).not.toBeNull();
      const actualGoalKey = controller.getSessionState().goalKey;
      expect(actualGoalKey).not.toBeNull();
      if (actualGoalKey === null) throw new Error("expected goalKey");
      controller.recordCompleted();
      controller.setCachedDiagnostics(actualGoalKey, makeDiagnostics());
      getCachedStatsSpy.mockClear();

      // Start run 1 (uses cached diagnostics + cached WordlistIndex — zero storage calls).
      const lock1 = controller.beginTestRun({
        ...ctx,
        words: SAMPLE_WORDS,
        initialCount: 10,
      });
      expect(lock1).not.toBeNull();
      expect(lock1?.kind).toBe("adaptive");
      expect(lock1?.p).toBe(DEFAULT_ADAPTIVE_POLICY.adaptiveWordProbability);
      expect(lock1?.targets.length).toBeGreaterThanOrEqual(2);
      // Zero-jank: cached diagnostics hit, so storage was NOT called synchronously.
      expect(getCachedStatsSpy).not.toHaveBeenCalled();

      const words1 = Array.from({ length: 10 }, () => controller.nextWord());
      expect(words1.every((w) => typeof w === "string" && w.length > 0)).toBe(
        true,
      );

      // WordlistIndex cached once per (language, wordCount).
      const cachedIndexBefore = controller.getCachedWordlistIndex(
        "english",
        SAMPLE_WORDS.length,
      );
      expect(cachedIndexBefore).toBeDefined();

      // Simulate Tab abort after 1.5s.
      now += 1500;
      controller.recordAborted("log_abort_1");
      expect(controller.getSessionState().lock).toEqual(lock1);

      // Start run 2 after Tab restart: EXACT same lock, FRESH words!
      now += 500;
      const lock2 = controller.beginTestRun({
        ...ctx,
        words: SAMPLE_WORDS,
        initialCount: 10,
      });
      expect(lock2).toEqual(lock1);
      expect(
        controller.getCachedWordlistIndex("english", SAMPLE_WORDS.length),
      ).toBe(cachedIndexBefore);
      expect(getCachedStatsSpy).not.toHaveBeenCalled();

      const words2 = Array.from({ length: 10 }, () => controller.nextWord());
      expect(words2).not.toEqual(words1);

      // Verify sessionStorage preserves lock across accidental refresh within 30m.
      expect(sessionStore.getItem(ADAPTIVE_SESSION_STORAGE_KEY)).not.toBeNull();
      const refreshedController = createAdaptiveController({
        storage,
        localStorage: localStore,
        sessionStorage: sessionStore,
        now: () => now + 60_000,
        rng,
        policy: { ...DEFAULT_ADAPTIVE_POLICY, probeCadence: 0 },
      });
      refreshedController.setCachedDiagnostics(
        actualGoalKey,
        makeDiagnostics(),
      );
      const lockAfterRefresh = refreshedController.beginTestRun({
        ...ctx,
        words: SAMPLE_WORDS,
        initialCount: 10,
      });
      expect(lockAfterRefresh).toEqual(lock1);

      // Complete test: unlocks session so next test rolls a fresh lock!
      now += 5000;
      controller.recordCompleted("log_complete_1");
      expect(controller.getSessionState().lock).toBeNull();

      // Next test can roll a probe if policy cadence triggers (test with probeCadence: 1).
      const probeController = createAdaptiveController({
        storage,
        localStorage: localStore,
        sessionStorage: sessionStore,
        now: () => now + 1000,
        rng,
        policy: { ...DEFAULT_ADAPTIVE_POLICY, probeCadence: 1 },
      });
      probeController.setCachedDiagnostics(actualGoalKey, makeDiagnostics());
      const nextLock = probeController.beginTestRun({
        ...ctx,
        words: SAMPLE_WORDS,
        initialCount: 10,
      });
      expect(nextLock?.kind).toBe("probe");
      expect(nextLock?.p).toBe(0);
    });

    it("supports timed-mode streaming via initial pickText buffer then nextWord()", () => {
      const controller = createAdaptiveController({
        localStorage: createMemoryKvStore(),
        sessionStorage: createMemoryKvStore(),
        rng: createDeterministicRng(99),
      });
      controller.setEnabled(true);

      const lock = controller.beginTestRun({
        mode: "time",
        mode2: 15,
        language: "english",
        words: SAMPLE_WORDS,
        initialCount: 5,
      });
      expect(lock).not.toBeNull();

      // Draw 20 words: first 5 from initial pickText buffer, remaining 15 from streaming picker.nextWord().
      const drawn = Array.from({ length: 20 }, () => controller.nextWord());
      expect(drawn.every((w) => w !== null && SAMPLE_WORDS.includes(w))).toBe(
        true,
      );
    });
  });

  describe("WordsGenerator integration (punctuation & numbers preserved)", () => {
    it("generates adaptive words while preserving downstream punctuation and numbers passes", async () => {
      adaptiveEngine.setEnabled(true);
      setConfig("mode", "words");
      setConfig("words", 15);
      setConfig("language", "english");
      setConfig("punctuation", true);
      setConfig("numbers", false);
      takeTestSettings({
        text: [],
        mode: "repeat",
        limit: { mode: "word", value: 0 },
        pipeDelimiter: false,
      });

      const gen = await WordsGenerator.generateWords(
        { name: "english", words: SAMPLE_WORDS },
        () => true,
      );

      expect(gen.words).toHaveLength(15);
      expect(adaptiveEngine.getActiveAdaptiveMeta()).toBeDefined();
      // Punctuation pass runs after base word selection: first word is capitalized.
      expect(/^[A-Z]/.test(gen.words[0] ?? "")).toBe(true);

      // Streaming getNextWord continues to work cleanly.
      const streamed = await WordsGenerator.getNextWord(
        15,
        100,
        gen.words[14]?.trim(),
        gen.words[13]?.trim(),
      );
      expect(streamed.word.length).toBeGreaterThan(0);
    });
  });

  describe("RawLogV1_1.adaptive stamping & CompletedEvent.adaptiveKind", () => {
    it("stamps adaptive metadata on both completed and aborted v1.1 logs, and omits when off", async () => {
      vi.useFakeTimers();
      try {
        const storage = createAnalysisStorage(new MemoryAnalysisDriver());
        const sealed: RawLogV1_1[] = [];
        const capture = new KeystrokeCaptureController({
          storage,
          appVersion: "26.43.0",
          platform: "mac",
          nowEpochMs: () => 1_796_000_000_000,
          onLogSealed: (log) => sealed.push(log),
        });

        const adaptiveMeta = {
          kind: "adaptive" as const,
          policyVersion: "d1.0",
          p: 0.4,
          targets: ["th", "he"],
        };

        // 1. Completed run with adaptive metadata.
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyT", "t", 100));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyT", "t", 150));
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyH", "h", 160));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyH", "h", 210));
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyE", "e", 220));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyE", "e", 270));
        capture.finishRun(
          makeCaptureMeta({ aborted: false, adaptive: adaptiveMeta }),
        );

        // 2. Aborted run (>=3 keys) with adaptive metadata.
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyT", "t", 500));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyT", "t", 545));
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyE", "e", 555));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyE", "e", 600));
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyH", "h", 610));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyH", "h", 650));
        capture.finishRun(
          makeCaptureMeta({
            aborted: true,
            adaptive: adaptiveMeta,
            abortEvent: makeKeyEvent("keydown", "Tab", "Tab", 700),
          }),
        );

        // 3. Free run (adaptive omitted).
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyT", "t", 900));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyT", "t", 950));
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyH", "h", 960));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyH", "h", 1000));
        capture.handleKeyDown(makeKeyEvent("keydown", "KeyE", "e", 1010));
        capture.handleKeyUp(makeKeyEvent("keyup", "KeyE", "e", 1050));
        capture.finishRun(makeCaptureMeta({ aborted: false }));

        await capture.flushPendingSaves();

        expect(sealed).toHaveLength(3);
        expect(validateRawLogV1_1(sealed[0]).ok).toBe(true);
        expect(sealed[0]?.aborted).toBe(false);
        expect(sealed[0]?.adaptive).toEqual(adaptiveMeta);

        expect(validateRawLogV1_1(sealed[1]).ok).toBe(true);
        expect(sealed[1]?.aborted).toBe(true);
        expect(sealed[1]?.adaptive).toEqual(adaptiveMeta);

        expect(validateRawLogV1_1(sealed[2]).ok).toBe(true);
        expect(sealed[2]?.adaptive).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("attaches adaptiveKind to CompletedEvent when enabled and omits it cleanly when off", () => {
      setConfig("mode", "words");
      setConfig("words", 10);
      setConfig("language", "english");
      takeTestSettings({
        text: [],
        mode: "repeat",
        limit: { mode: "word", value: 0 },
        pipeDelimiter: false,
      });

      const makeMinimalEventLog = (): EventLog => {
        resetTestEvents();
        logTestEvent("timer", 1000, { event: "start", timer: 0, date: 1000 });
        logTestEvent("timer", 5000, { event: "end", timer: 4, date: 5000 });
        return buildEventLog();
      };

      // When adaptive is OFF: adaptiveKind omitted and result is NOT malformed.
      adaptiveEngine.setEnabled(false);
      const freeResult = buildResultData(makeMinimalEventLog(), {
        type: "completed",
      });
      expect(freeResult.malformed).toBe(false);
      expect("adaptiveKind" in freeResult.completedEvent).toBe(false);

      // When adaptive is ON: adaptiveKind is stamped ("probe" or "adaptive") and not malformed.
      adaptiveEngine.setEnabled(true);
      const lock = adaptiveEngine.beginTestRun({
        mode: "words",
        mode2: 10,
        language: "english",
        words: SAMPLE_WORDS,
        initialCount: 10,
      });
      expect(lock).not.toBeNull();
      const adaptiveResult = buildResultData(makeMinimalEventLog(), {
        type: "completed",
      });
      expect(adaptiveResult.malformed).toBe(false);
      expect(adaptiveResult.completedEvent.adaptiveKind).toBe(lock?.kind);
    });
  });

  describe("quiet cross-session milestones", () => {
    it("persists baselines, stays silent within 6h, fires once across sessions, and caps at 1/session", async () => {
      const localStore = createMemoryKvStore();
      const sessionStore = createMemoryKvStore();
      let now = 1_796_000_000_000;

      const driver = new MemoryAnalysisDriver();
      const storage = createAnalysisStorage(driver);

      const controller = createAdaptiveController({
        storage,
        localStorage: localStore,
        sessionStorage: sessionStore,
        now: () => now,
        loadLanguageWords: async () => SAMPLE_WORDS,
      });

      const completedLog: RawLogV1_1 = {
        v: "1.1",
        logId: "01JDM8Z6N3K8Q7M4W2P9V1X0AB",
        aborted: false,
        startedAt: now,
        appVersion: "26.43.0",
        clock: "event.timeStamp",
        previewMs: 200,
        platform: "mac",
        settings: {
          stopOnError: "off",
          blindMode: false,
          lazyMode: false,
          emulatedLayout: null,
          source: "free",
        },
        goal: {
          id: "goal_10w",
          mode: "words",
          mode2: 10,
          language: "english",
          layout: "qwerty",
          kind: "peak",
        },
        target: "the end now",
        events: [
          { t: 0, d: 50, code: "KeyT", key: "t" },
          { t: 180, d: 50, code: "KeyH", key: "h" },
          { t: 320, d: 50, code: "KeyE", key: "e" },
          { t: 400, d: 50, code: "Space", key: " " },
          { t: 480, d: 50, code: "KeyE", key: "e" },
          { t: 550, d: 50, code: "KeyN", key: "n" },
          { t: 620, d: 50, code: "KeyD", key: "d" },
          { t: 700, d: 50, code: "Space", key: " " },
          { t: 780, d: 50, code: "KeyN", key: "n" },
          { t: 840, d: 50, code: "KeyO", key: "o" },
          { t: 900, d: 50, code: "KeyW", key: "w" },
        ],
      };

      // Seed storage with slow "th" logs so baseline gets captured cleanly.
      for (let i = 0; i < 15; i += 1) {
        const log: RawLogV1_1 = {
          ...completedLog,
          logId: `01JDM8Z6N3K8Q7M4W2P9V1X0${String(i).padStart(2, "0")}`,
          startedAt: now + i * 1000,
        };
        await storage.saveLog(log);
      }

      // First evaluation initializes baseline silently (returns null).
      const first = await controller.handleLogSaved(completedLog);
      expect(first).toBeNull();
      expect(controller.getActiveMilestone()).toBeNull();
      expect(controller.getShownMilestonesThisSession()).toBe(0);

      // Baseline is persisted in localStorage.
      const savedBaselinesRaw = localStore.getItem(
        MILESTONE_BASELINES_STORAGE_KEY,
      );
      expect(savedBaselinesRaw).not.toBeNull();
      if (savedBaselinesRaw === null) throw new Error("expected baselines");
      const goalKey = makeGoalKey({
        goalId: "goal_10w",
        mode: "words",
        mode2: 10,
        language: "english",
      });
      const parsedBaselines = JSON.parse(savedBaselinesRaw) as Record<
        string,
        Record<string, { effectiveCostMs: number; estimatedWpmGain: number }>
      >;
      expect(parsedBaselines[goalKey]?.["th"]).toBeDefined();

      // Advance time by 7 hours (> 6h cross-session requirement) and simulate a clear improvement on "th"
      // by overwriting storage with fast "th" runs (60 ms instead of 180 ms).
      now += 7 * 60 * 60 * 1000;
      await storage.clearAll();
      for (let i = 0; i < 20; i += 1) {
        const fastLog: RawLogV1_1 = {
          ...completedLog,
          logId: `01JDM9Z6N3K8Q7M4W2P9V1X0${String(i).padStart(2, "0")}`,
          startedAt: now + i * 1000,
          events: [
            { t: 0, d: 45, code: "KeyT", key: "t" },
            { t: 60, d: 45, code: "KeyH", key: "h" },
            { t: 120, d: 45, code: "KeyE", key: "e" },
            { t: 185, d: 45, code: "Space", key: " " },
            { t: 255, d: 45, code: "KeyE", key: "e" },
            { t: 315, d: 45, code: "KeyN", key: "n" },
            { t: 375, d: 45, code: "KeyD", key: "d" },
            { t: 440, d: 45, code: "Space", key: " " },
            { t: 510, d: 45, code: "KeyN", key: "n" },
            { t: 570, d: 45, code: "KeyO", key: "o" },
            { t: 630, d: 45, code: "KeyW", key: "w" },
          ],
        };
        await storage.saveLog(fastLog);
      }

      const celebrated = await controller.handleLogSaved({
        ...completedLog,
        logId: "01JDM9Z6N3K8Q7M4W2P9V1X099",
        startedAt: now,
      });

      expect(celebrated).not.toBeNull();
      expect(celebrated?.costDropRatio).toBeGreaterThanOrEqual(0.1);
      expect(celebrated?.wpmGain).toBeGreaterThanOrEqual(0.5);
      expect(controller.getActiveMilestone()?.milestone).toEqual(celebrated);
      expect(controller.getShownMilestonesThisSession()).toBe(1);

      // Session cap (max 1/session): a second cross-session check in the same session stays silent.
      now += 7 * 60 * 60 * 1000;
      const second = await controller.handleLogSaved({
        ...completedLog,
        logId: "01JDM9Z6N3K8Q7M4W2P9V1X100",
        startedAt: now,
      });
      expect(second).toBeNull();
      expect(controller.getShownMilestonesThisSession()).toBe(1);
    });
  });
});
