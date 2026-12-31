import type { SkillCandidate } from "@monkeytype/analysis";
import { COLD_GAP_MS } from "@monkeytype/analysis";
import { beforeEach, describe, expect, it } from "vitest";

import {
  BLEND_TARGET_RUNS,
  CLEAN_LOCK_BURST_WORDS,
  CLEAN_LOCK_HITS,
  CLEAN_LOCK_MAX_BURSTS,
  collapsePreview,
  DEFAULT_TRAIN_GOAL_KEY,
  ensureSkillQueued,
  getActiveLogSource,
  getActiveSkill,
  getCleanDots,
  getCleanHitsCount,
  getCleanLockPayoff,
  getLandingMode,
  getRibbonText,
  getTrainPhase,
  getTrainWordLimit,
  initTrainSession,
  isPreviewCollapsed,
  isTestMode,
  isTrainMode,
  isTrainRun,
  LANDING_MODE_STORAGE_KEY,
  onTrainRunCompleted,
  pickNextTrainWord,
  recordCleanLockRep,
  resetPreviewForNewRun,
  resetTrainSessionForTesting,
  setFingerOverride,
  setLandingMode,
} from "../../src/ts/analysis/trainSession";
import {
  getTrainingState,
  reloadTrainingStateForTesting,
  TRAINING_STATE_STORAGE_KEY,
  updateTrainingState,
} from "../../src/ts/analysis/trainingState";

function makeCandidates(): {
  target: SkillCandidate;
  measured: SkillCandidate[];
} {
  const target: SkillCandidate = {
    feature: "ld",
    carrierWords: ["hold", "old", "could", "would"],
    cause: "order_error",
    transitionClass: "cross-hand",
    effectiveCostMs: 140,
    errorRate: 0.35,
    cleanN: 40,
  };
  const control: SkillCandidate = {
    feature: "th",
    carrierWords: ["the", "that", "them", "this"],
    cause: "mechanical",
    transitionClass: "cross-hand",
    effectiveCostMs: 135,
    errorRate: 0.12,
    cleanN: 40,
  };
  return { target, measured: [target, control] };
}

describe("trainSession", () => {
  beforeEach(() => {
    window.localStorage.removeItem(LANDING_MODE_STORAGE_KEY);
    window.localStorage.removeItem(TRAINING_STATE_STORAGE_KEY);
    reloadTrainingStateForTesting();
    resetTrainSessionForTesting("train");
  });

  it("defaults to Train mode, toggles to Test pure uniform mode, and persists in localStorage", () => {
    expect(getLandingMode()).toBe("train");
    expect(isTrainMode()).toBe(true);
    expect(isTestMode()).toBe(false);
    expect(isTrainRun()).toBe(true);
    expect(getActiveLogSource()).toBe("drill");

    setLandingMode("test");
    expect(window.localStorage.getItem(LANDING_MODE_STORAGE_KEY)).toBe("test");
    expect(LANDING_MODE_STORAGE_KEY).toBe("beavertype:sessionMode");
    expect(isTestMode()).toBe(true);
    expect(isTrainRun()).toBe(false);
    expect(getActiveLogSource()).toBe("free");
    expect(getTrainWordLimit()).toBeNull();
    expect(pickNextTrainWord(() => "uniform")).toBeNull();
  });

  it("skips cold check when nothing is due and goes straight to Clean Lock on run 1", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    const { target, measured } = makeCandidates();
    ensureSkillQueued(target, measured, { now });

    const phase = initTrainSession({ now, force: true });
    expect(phase).toBe("clean_lock");
    expect(getActiveSkill()?.feature).toBe("ld");
    expect(getActiveLogSource()).toBe("drill");
    expect(getTrainWordLimit()).toBe(CLEAN_LOCK_BURST_WORDS);
    expect(getRibbonText()).toBe("Focus: ld · Clean Lock");
    expect(isPreviewCollapsed()).toBe(false);

    // First keystroke collapses the preview immediately.
    collapsePreview();
    expect(isPreviewCollapsed()).toBe(true);

    // Restarting before typing re-shows it during Clean Lock.
    resetPreviewForNewRun();
    expect(isPreviewCollapsed()).toBe(false);
  });

  it("plans 2 blinded Warm-up & check-in cold checks when returning after >= 6h with due consolidating skill", () => {
    const baseTime = Date.parse("2026-12-29T10:00:00Z");
    const returnTime = baseTime + COLD_GAP_MS + 60_000;
    const { target, measured } = makeCandidates();
    ensureSkillQueued(target, measured, { now: baseTime });

    // Move treated skill to consolidating so it becomes due after >= 6h.
    updateTrainingState((state) => {
      const bucket = state.byGoal[DEFAULT_TRAIN_GOAL_KEY];
      if (bucket === undefined) return state;
      return {
        ...state,
        byGoal: {
          ...state.byGoal,
          [DEFAULT_TRAIN_GOAL_KEY]: {
            lastSessionEndAt: baseTime,
            skills: bucket.skills.map((s) =>
              s.arm === "treated"
                ? { ...s, stage: "consolidating", updatedAt: baseTime }
                : { ...s, updatedAt: baseTime },
            ),
          },
        },
      };
    });

    const phase = initTrainSession({ now: returnTime, force: true });
    expect(phase).toBe("cold_check");
    expect(getActiveLogSource()).toBe("cold_check");
    expect(getRibbonText()).toBe("Warm-up & check-in · 1/2");

    // Picked words mix blinded treated & control carrier words.
    const drawn = Array.from({ length: 4 }, () =>
      pickNextTrainWord(() => "random"),
    );
    expect(drawn.some((w) => target.carrierWords.includes(w ?? ""))).toBe(true);
    expect(
      drawn.some((w) => ["the", "that", "them", "this"].includes(w ?? "")),
    ).toBe(true);

    onTrainRunCompleted({ now: returnTime + 10_000 });
    expect(getTrainPhase()).toBe("cold_check");
    expect(getRibbonText()).toBe("Warm-up & check-in · 2/2");

    onTrainRunCompleted({ now: returnTime + 20_000 });
    expect(getTrainPhase()).not.toBe("cold_check");
  });

  it("graduates Clean Lock to Blend at 5 green dots OR 3 bursts and emits Before->After payoff", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    const { target, measured } = makeCandidates();
    ensureSkillQueued(target, measured, { now });
    initTrainSession({ now, force: true });

    // 5 clean hits graduate on the first burst.
    for (let i = 0; i < CLEAN_LOCK_HITS; i++) {
      const outcome = recordCleanLockRep({
        rightOrder: true,
        gapMs: 115,
        overlapMs: 0,
        durationMs: 240,
        clean: true,
        swapped: false,
      });
      expect(outcome).toBe("hit");
    }
    expect(getCleanHitsCount()).toBe(5);
    expect(getCleanDots()).toHaveLength(5);

    onTrainRunCompleted({ now: now + 5_000 });
    expect(getTrainPhase()).toBe("blend");
    expect(getCleanLockPayoff()?.label).toMatch(
      /^ld swaps \d+% → \d+% · gap \d+ms → \d+ms$/,
    );
    expect(isPreviewCollapsed()).toBe(true);

    // Finish Blend runs -> moves to consolidating.
    for (let i = 0; i < BLEND_TARGET_RUNS; i++) {
      onTrainRunCompleted({ now: now + 10_000 + i * 5_000 });
    }
    const stored = getTrainingState().byGoal[
      DEFAULT_TRAIN_GOAL_KEY
    ]?.skills.find((s) => s.feature === "ld");
    expect(stored?.stage).toBe("consolidating");
  });

  it("never traps in Clean Lock: graduates after 3 bursts even with 0 green dots", () => {
    const now = Date.parse("2026-12-30T12:00:00Z");
    const { target, measured } = makeCandidates();
    ensureSkillQueued(target, measured, { now });
    initTrainSession({ now, force: true });

    for (let b = 0; b < CLEAN_LOCK_MAX_BURSTS; b++) {
      recordCleanLockRep({
        rightOrder: false,
        gapMs: 5,
        overlapMs: 0,
        durationMs: 500,
        clean: false,
        swapped: true,
      });
      onTrainRunCompleted({ now: now + b * 5_000 });
    }

    expect(getTrainPhase()).toBe("blend");
    expect(getCleanLockPayoff()).not.toBeNull();
  });

  it("re-reads beavertype:sessionMode and skips cold check when clean_lock was started within 10s", () => {
    const baseTime = Date.parse("2026-12-29T10:00:00Z");
    const returnTime = baseTime + COLD_GAP_MS + 60_000;
    const { target, measured } = makeCandidates();
    ensureSkillQueued(target, measured, { now: baseTime });

    // Simulate V2.0c "Train this" on /analysis: switch key to "train", place a
    // clean_lock treated skill at the front with updatedAt = returnTime - 2000.
    window.localStorage.setItem(LANDING_MODE_STORAGE_KEY, "test");
    setLandingMode("test");
    window.localStorage.setItem(LANDING_MODE_STORAGE_KEY, "train");
    updateTrainingState((state) => {
      const bucket = state.byGoal[DEFAULT_TRAIN_GOAL_KEY];
      if (bucket === undefined) return state;
      return {
        ...state,
        byGoal: {
          ...state.byGoal,
          [DEFAULT_TRAIN_GOAL_KEY]: {
            lastSessionEndAt: baseTime,
            skills: bucket.skills.map((s) =>
              s.arm === "treated"
                ? { ...s, stage: "clean_lock", updatedAt: returnTime - 2_000 }
                : { ...s, stage: "consolidating", updatedAt: baseTime },
            ),
          },
        },
      };
    });

    const phase = initTrainSession({ now: returnTime, force: true });
    expect(isTrainMode()).toBe(true);
    expect(phase).toBe("clean_lock");
    expect(getActiveSkill()?.feature).toBe("ld");
  });

  it("persists 1-click finger override into trainingState.ts", () => {
    setFingerOverride("KeyL", "R3");
    expect(getTrainingState().fingerOverrides["KeyL"]).toBe("R3");
  });
});
