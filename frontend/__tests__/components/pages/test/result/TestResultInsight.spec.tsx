import type { RawLogV1_1 } from "@monkeytype/analysis";
import type { JSXElement } from "solid-js";

import { render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/solid-router", () => ({
  Link: (props: { to: string; children?: JSXElement }) => (
    <a href={props.to}>{props.children}</a>
  ),
  createLink: <T,>(component: T): T => component,
}));

vi.mock("../../../../../src/ts/test/test-logic", () => ({
  restartTest: vi.fn(),
}));
vi.mock("../../../../../src/ts/test/engine/commands", () => ({
  retrySave: vi.fn(),
}));
vi.mock("../../../../../src/ts/queries/user", () => ({
  getUserData: () => undefined,
}));

vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultChart",
  () => ({
    ResultChart: () => <div data-mock="ResultChart" />,
  }),
);
vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultMainStats",
  () => ({
    ResultMainStats: () => <div data-mock="ResultMainStats" />,
  }),
);
vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultSecondaryStats",
  () => ({
    ResultSecondaryStats: () => <div data-mock="ResultSecondaryStats" />,
  }),
);
vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultMilestoneCallout",
  () => ({
    ResultMilestoneCallout: () => <div data-mock="ResultMilestoneCallout" />,
  }),
);
vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultAdaptiveBanner",
  () => ({
    ResultAdaptiveBanner: () => <div data-mock="ResultAdaptiveBanner" />,
  }),
);
vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultWordsHistory",
  () => ({
    ResultWordsHistory: () => <div data-mock="ResultWordsHistory" />,
  }),
);
vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultReplay",
  () => ({
    ResultReplay: () => <div data-mock="ResultReplay" />,
  }),
);
vi.mock(
  "../../../../../src/ts/components/pages/test/result/ResultButtons",
  () => ({
    ResultButtons: () => <div data-mock="ResultButtons" />,
  }),
);

import type { ResultData } from "../../../../../src/ts/test/engine/result-data";

import { adaptiveEngine } from "../../../../../src/ts/analysis/adaptive";
import {
  recordSessionRawLog,
  resetInsightStateForTesting,
} from "../../../../../src/ts/analysis/insight";
import { analysisStorage } from "../../../../../src/ts/analysis/storage";
import { TestResult } from "../../../../../src/ts/components/pages/test/result/TestResult";
import { setIsScreenshotting } from "../../../../../src/ts/states/core";
import { setGlarsesMode } from "../../../../../src/ts/states/glarses-mode";
import { hideCrown } from "../../../../../src/ts/states/result";
import { setResultData } from "../../../../../src/ts/test/engine/state";

function makeSlipLog(idx: number, startedAt: number): RawLogV1_1 {
  return {
    v: "1.1",
    logId: `01JDM9Z6N3K8Q7M4W2P9T1R${String(idx).padStart(3, "0")}`,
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
      id: "goal_test",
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

const FAKE_RESULT_DATA = {
  completedEvent: { timestamp: Date.now() },
  malformed: false,
  check: "ok",
  afkDetected: false,
  end: { type: "completed" },
  eventLog: [],
} as unknown as ResultData;

describe("TestResult MotorInsightModal mount & modal priority", () => {
  beforeEach(async () => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    adaptiveEngine.resetForTesting();
    resetInsightStateForTesting();
    setIsScreenshotting(false);
    setGlarsesMode(false);
    hideCrown();
    setResultData(FAKE_RESULT_DATA);
    await analysisStorage.clearAll();
  });

  afterEach(async () => {
    setResultData(null);
    adaptiveEngine.resetForTesting();
    resetInsightStateForTesting();
    await analysisStorage.clearAll();
    vi.restoreAllMocks();
  });

  it("suppresses MotorInsightModal when adaptiveEngine has a pending milestone", async () => {
    const now = Date.now();
    recordSessionRawLog(makeSlipLog(1, now - 20_000));
    recordSessionRawLog(makeSlipLog(2, now - 10_000));
    recordSessionRawLog(makeSlipLog(3, now));

    vi.spyOn(adaptiveEngine, "getActiveMilestone").mockReturnValue({
      goalKey: "goal_test|words|10|english",
      logId: "01JDM9Z6N3K8Q7M4W2P9T1R003",
      milestone: {
        transition: "th",
        previousCostMs: 180,
        currentCostMs: 120,
        costDropRatio: 0.33,
        wpmGain: 1.5,
        sinceMs: 8 * 60 * 60 * 1000,
      },
    });

    const { container } = render(() => <TestResult />);

    // Flush microtasks so async resolver would have settled if unblocked.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      container.querySelector('[data-ui-element="motorInsightModal"]'),
    ).toBeNull();
  });

  it("never mounts MotorInsightModal on TestResult even when repeat errors fire (Phase 0B trust reset)", async () => {
    const now = Date.now();
    recordSessionRawLog(makeSlipLog(1, now - 20_000));
    recordSessionRawLog(makeSlipLog(2, now - 10_000));
    recordSessionRawLog(makeSlipLog(3, now));

    const { container } = render(() => <TestResult />);

    // Flush microtasks to verify no async modal appears.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      container.querySelector('[data-ui-element="motorInsightModal"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-ui-element="milestoneCelebrationModal"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-ui-element="resultCollisionCallout"]'),
    ).toBeNull();
  });
});
