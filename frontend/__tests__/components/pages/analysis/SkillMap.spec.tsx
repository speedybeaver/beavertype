import type {
  ColdCheckRecord,
  RawLogV1_1,
  SkillTrackEntry,
} from "@monkeytype/analysis";

import { TrainingStateV2Schema } from "@monkeytype/contracts/analysis";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  adaptiveEngine,
  goalKeyOf,
} from "../../../../src/ts/analysis/adaptive";
import {
  createGoal,
  getActiveGoal,
  type LocalGoal,
  resetGoalsStoreForTesting,
  toGoalSpec,
} from "../../../../src/ts/analysis/goals";
import { analysisStorage } from "../../../../src/ts/analysis/storage";
import {
  getTrainingState,
  reloadTrainingStateForTesting,
  TRAINING_STATE_STORAGE_KEY,
  updateTrainingState,
} from "../../../../src/ts/analysis/trainingState";
import {
  getActiveSkill,
  getTrainPhase,
  initTrainSession,
  isTrainMode,
  LANDING_MODE_STORAGE_KEY,
  resetTrainSessionForTesting,
} from "../../../../src/ts/analysis/trainSession";
import { generateUlid } from "../../../../src/ts/analysis/ulid";
import { AnalysisPage } from "../../../../src/ts/components/pages/analysis/AnalysisPage";
import {
  masteredOn,
  startTraining,
  summarizeTestSpeed,
  treatedSkills,
} from "../../../../src/ts/components/pages/analysis/skillMap";
import * as JSONData from "../../../../src/ts/utils/json-data";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("../../../../src/ts/router/navigate", () => ({ navigate }));

const DAY = 86_400_000;
const START = Date.UTC(2026, 10, 2, 12);
const WORDS = ["then", "that", "this", "other"];

/** `slow` letters take longer, so the pairs ending in them become bottlenecks. */
function makeLog(
  goal: LocalGoal | null,
  startedAt: number,
  options: {
    iki?: number;
    slow?: string;
    settings?: Partial<RawLogV1_1["settings"]>;
    adaptive?: RawLogV1_1["adaptive"];
  } = {},
): RawLogV1_1 {
  const target = WORDS.join(" ");
  let t = 0;
  return {
    v: "1.1",
    logId: generateUlid(startedAt),
    aborted: false,
    startedAt,
    appVersion: "test",
    clock: "event.timeStamp",
    previewMs: 200,
    platform: "mac",
    settings: {
      stopOnError: "off",
      blindMode: false,
      lazyMode: false,
      emulatedLayout: null,
      source: "free",
      ...options.settings,
    },
    goal:
      goal !== null
        ? toGoalSpec(goal)
        : { mode: "words", mode2: 4, language: "english", kind: "peak" },
    target,
    events: Array.from(target, (key, i) => {
      if (i > 0) t += key === options.slow ? 200 : (options.iki ?? 100);
      return {
        t,
        d: 60,
        code: key === " " ? "Space" : `Key${key.toUpperCase()}`,
        key,
      };
    }),
    ...(options.adaptive !== undefined ? { adaptive: options.adaptive } : {}),
  };
}

function coldCheck(day: string): ColdCheckRecord {
  return { day, effectiveCostMs: 80, errorRate: 0, n: 12, passed: true };
}

function makeSkill(
  feature: string,
  patch: Partial<SkillTrackEntry> = {},
): SkillTrackEntry {
  return {
    id: `junc:${feature}`,
    feature,
    carrierWords: ["world"],
    cause: "mechanical",
    recipe: "roll_experiment",
    arm: "treated",
    stage: "queued",
    baseline: {
      effectiveCostMs: 160,
      errorRate: 0.03,
      cleanN: 60,
      capturedAt: START,
    },
    coldChecks: [],
    netWpmDelta: 0,
    updatedAt: START,
    ...patch,
  };
}

const MASTERED = makeSkill("ld", {
  stage: "mastered",
  netWpmDelta: 1.4,
  coldChecks: ["2026-11-03", "2026-11-04", "2026-11-08"].map(coldCheck),
});

const block = (container: HTMLElement, name: string): HTMLElement => {
  const el = container.querySelector<HTMLElement>(
    `[data-ui-element="${name}"]`,
  );
  if (el === null) throw new Error(`no ${name}`);
  return el;
};

let goal: LocalGoal;

beforeEach(async () => {
  vi.spyOn(JSONData, "getLanguage").mockResolvedValue({
    name: "english",
    words: WORDS,
  });
  window.localStorage.clear();
  navigate.mockClear();
  resetGoalsStoreForTesting();
  adaptiveEngine.resetForTesting();
  reloadTrainingStateForTesting();
  resetTrainSessionForTesting();
  await analysisStorage.clearAll();
  goal = createGoal({
    label: "Test goal",
    mode: "words",
    mode2: 4,
    language: "english",
    kind: "peak",
  });
});

afterEach(async () => {
  await analysisStorage.clearAll();
  vi.restoreAllMocks();
});

const setSkills = (skills: SkillTrackEntry[]): void => {
  updateTrainingState((s) => ({
    ...s,
    byGoal: { [goalKeyOf(toGoalSpec(goal))]: { skills } },
  }));
};

describe("skill map page", () => {
  it("shows three blocks and keeps the raw telemetry closed", async () => {
    const { container } = render(() => <AnalysisPage />);
    expect(block(container, "skillMapHero")).toBeInTheDocument();
    expect(block(container, "skillTrack")).toBeInTheDocument();
    expect(block(container, "handMap")).toBeInTheDocument();
    expect(block(container, "heroSpeedBanked")).toHaveTextContent("0.0 WPM");

    expect(block(container, "rawTelemetry")).not.toHaveAttribute("open");
    expect(screen.queryByText("Top Bottlenecks")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText(/^Raw telemetry/));
    expect(block(container, "rawTelemetry")).toHaveAttribute("open");
    expect(await screen.findByText("Top Bottlenecks")).toBeInTheDocument();
    expect(screen.getByText("Adaptive Engine")).toBeInTheDocument();
  });

  it("sorts skills by stage, banks mastered ones only and hides controls", () => {
    setSkills([
      MASTERED,
      makeSkill("de", {
        stage: "consolidating",
        netWpmDelta: 9,
        coldChecks: [coldCheck("2026-11-03")],
      }),
      makeSkill("ing", { stage: "slipping" }),
      makeSkill("zz", { arm: "control", stage: "mastered", netWpmDelta: 5 }),
    ]);
    const { container } = render(() => <AnalysisPage />);

    expect(block(container, "heroSpeedBanked")).toHaveTextContent("1.4 WPM");
    const mastered = block(container, "skillsMastered");
    expect(mastered).toHaveTextContent("ld");
    expect(mastered).toHaveTextContent("+1.4 WPM");
    expect(mastered).toHaveTextContent("Nov 8");
    expect(block(container, "skillsConsolidating")).toHaveTextContent(
      "de1/2 cold days",
    );
    expect(block(container, "skillsSlipping")).toHaveTextContent("ing");
    expect(container.querySelector('[data-skill="zz"]')).toBeNull();
  });

  it("trains an up-next skill with one click", async () => {
    // the user already visited the test page, in Test mode
    resetTrainSessionForTesting("test");
    initTrainSession();
    for (let i = 0; i < 40; i += 1) {
      await analysisStorage.saveLog(
        makeLog(goal, START + i * 60_000, { slow: "h" }),
      );
    }
    const { container } = render(() => <AnalysisPage />);
    const upNext = block(container, "skillsUpNext");
    const [first] = await within(upNext).findAllByText("Train this");
    const rows = upNext.querySelectorAll("li");
    expect(rows.length).toBeLessThanOrEqual(3);
    // t->h is the slow step
    expect(rows[0]).toHaveTextContent("th");
    fireEvent.click(first as HTMLElement);

    const skills =
      getTrainingState().byGoal[goalKeyOf(toGoalSpec(goal))]?.skills ?? [];
    expect(skills[0]).toMatchObject({ arm: "treated", stage: "clean_lock" });
    expect(skills[0]?.feature).toContain("th");
    expect(TrainingStateV2Schema.safeParse(getTrainingState()).success).toBe(
      true,
    );
    expect(window.localStorage.getItem(LANDING_MODE_STORAGE_KEY)).toBe("train");
    // what the test page will show
    expect(isTrainMode()).toBe(true);
    expect(getTrainPhase()).toBe("clean_lock");
    expect(getActiveSkill()?.id).toBe(skills[0]?.id);
    // and still shows after a reload, when only the stored goal is known
    resetTrainSessionForTesting();
    expect(initTrainSession()).toBe("clean_lock");
    expect(getActiveSkill()?.id).toBe(skills[0]?.id);
    expect(navigate).toHaveBeenCalledWith({ to: "/" });
  });

  it("pins the right finger in one click, saves it and rebuilds the map", async () => {
    const { container } = render(() => <AnalysisPage />);
    const key = container.querySelector(
      '[data-ui-element="handMap"] [data-key-code="KeyE"]',
    ) as SVGGElement;

    fireEvent.mouseEnter(key);
    expect(block(container, "handMapKey")).toHaveTextContent("textbook guess");
    fireEvent.click(key);
    fireEvent.click(screen.getByLabelText("Use left ring for E"));

    expect(getTrainingState().fingerOverrides).toEqual({ KeyE: "L4" });
    expect(window.localStorage.getItem(TRAINING_STATE_STORAGE_KEY)).toContain(
      '"KeyE":"L4"',
    );
    await waitFor(() => {
      expect(block(container, "handMapKey")).toHaveTextContent(
        "L4 left ring · 100% sure · set by you",
      );
    });
    expect(key).toHaveAttribute("aria-label", "E, L4");

    fireEvent.click(screen.getByText("undo my fix"));
    expect(getTrainingState().fingerOverrides).toEqual({});
  });
});

describe("skill map logic", () => {
  it("measures speed on untargeted test runs only", () => {
    const targeted = {
      kind: "adaptive" as const,
      policyVersion: "d1.0",
      p: 0.4,
      targets: ["th"],
    };
    const speed = summarizeTestSpeed([
      makeLog(null, START, { iki: 100 }),
      makeLog(null, START + 1000, { iki: 80 }),
      makeLog(null, START + DAY, { iki: 60 }),
      makeLog(null, START, { iki: 20, settings: { source: "drill" } }),
      makeLog(null, START, { iki: 20, settings: { source: "cold_check" } }),
      makeLog(null, START, { iki: 20, adaptive: targeted }),
    ]);
    expect(speed.runs).toBe(3);
    expect(speed.days.map((d) => [d.day, d.runs])).toEqual([
      ["2026-11-02", 2],
      ["2026-11-03", 1],
    ]);
    expect(speed.p90).toBeGreaterThan(speed.median as number);
    expect(speed.p90).toBeLessThan(speed.days[1]?.wpm as number);
    expect(summarizeTestSpeed([])).toMatchObject({ median: null, days: [] });
  });

  it("dates mastery by the check that earned it, not the latest one", () => {
    expect(masteredOn(MASTERED)).toBe("2026-11-04");
    expect(masteredOn({ ...MASTERED, stage: "slipping" })).toBeNull();
  });

  it("counts a junction mastered under two goals once", () => {
    const state = {
      version: "ts2.0" as const,
      fingerOverrides: {},
      byGoal: {
        a: { skills: [MASTERED] },
        b: { skills: [{ ...MASTERED, netWpmDelta: 0.5 }] },
      },
    };
    expect(treatedSkills(state, null)).toEqual([MASTERED]);
  });

  it("puts a refreshed skill first and leaves the others alone", () => {
    const slipping = makeSkill("ing", { stage: "slipping" });
    setSkills([MASTERED, slipping]);
    const active = getActiveGoal() as LocalGoal;
    expect(startTraining(active, "ing", null, START + DAY)).toBe(true);
    expect(startTraining(active, "nope", null, START + DAY)).toBe(false);
    expect(
      getTrainingState().byGoal[goalKeyOf(toGoalSpec(goal))]?.skills,
    ).toEqual([
      { ...slipping, stage: "clean_lock", updatedAt: START + DAY },
      MASTERED,
    ]);
  });
});
