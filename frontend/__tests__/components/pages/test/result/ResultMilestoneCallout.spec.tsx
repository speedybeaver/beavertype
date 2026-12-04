import type { JSXElement } from "solid-js";

import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/solid-router", () => ({
  Link: (props: {
    to: string;
    tabIndex?: number;
    class?: string;
    children?: JSXElement;
  }) => (
    <a href={props.to} tabIndex={props.tabIndex} class={props.class}>
      {props.children}
    </a>
  ),
}));

import { makeGoalKey, type RawLogV1_1 } from "@monkeytype/analysis";

import {
  adaptiveEngine,
  MILESTONE_BASELINES_STORAGE_KEY,
} from "../../../../../src/ts/analysis/adaptive";
import { analysisStorage } from "../../../../../src/ts/analysis/storage";
import { ResultMilestoneCallout } from "../../../../../src/ts/components/pages/test/result/ResultMilestoneCallout";
import { setIsScreenshotting } from "../../../../../src/ts/states/core";
import * as JSONData from "../../../../../src/ts/utils/json-data";

describe("ResultMilestoneCallout", () => {
  beforeEach(async () => {
    adaptiveEngine.resetForTesting();
    setIsScreenshotting(false);
    await analysisStorage.clearAll();
    vi.spyOn(JSONData, "getLanguage").mockResolvedValue({
      name: "english",
      words: ["the", "end", "now", "that", "then"],
    });
  });

  afterEach(async () => {
    adaptiveEngine.resetForTesting();
    setIsScreenshotting(false);
    await analysisStorage.clearAll();
    vi.restoreAllMocks();
  });

  it("stays silent by default and renders a dismissible pill when a milestone fires", async () => {
    const { container } = render(() => <ResultMilestoneCallout />);
    expect(
      container.querySelector('[data-ui-element="resultMilestoneCallout"]'),
    ).toBeNull();

    const now = Date.now();
    const goalKey = makeGoalKey({
      goalId: "goal_test",
      mode: "words",
      mode2: 10,
      language: "english",
    });

    // Seed an older baseline (>6h ago) with slower "th" cost.
    window.localStorage.setItem(
      MILESTONE_BASELINES_STORAGE_KEY,
      JSON.stringify({
        [goalKey]: {
          th: {
            effectiveCostMs: 180,
            estimatedWpmGain: 4.5,
            rawN: 20,
            capturedAt: now - 8 * 60 * 60 * 1000,
          },
        },
      }),
    );

    const fastLog: RawLogV1_1 = {
      v: "1.1",
      logId: "01JDM9Z6N3K8Q7M4W2P9V1X001",
      aborted: false,
      startedAt: now,
      appVersion: "26.43.0",
      clock: "event.timeStamp",
      previewMs: 150,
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
      target: "the end now",
      events: [
        { t: 0, d: 45, code: "KeyT", key: "t" },
        { t: 55, d: 45, code: "KeyH", key: "h" },
        { t: 115, d: 45, code: "KeyE", key: "e" },
        { t: 175, d: 45, code: "Space", key: " " },
        { t: 240, d: 45, code: "KeyE", key: "e" },
        { t: 300, d: 45, code: "KeyN", key: "n" },
        { t: 360, d: 45, code: "KeyD", key: "d" },
        { t: 425, d: 45, code: "Space", key: " " },
        { t: 490, d: 45, code: "KeyN", key: "n" },
        { t: 550, d: 45, code: "KeyO", key: "o" },
        { t: 610, d: 45, code: "KeyW", key: "w" },
      ],
    };

    for (let i = 0; i < 15; i += 1) {
      await analysisStorage.saveLog({
        ...fastLog,
        logId: `01JDM9Z6N3K8Q7M4W2P9V1X0${String(i).padStart(2, "0")}`,
        startedAt: now + i * 1000,
      });
    }

    const milestone = await adaptiveEngine.handleLogSaved(fastLog);
    expect(milestone).not.toBeNull();

    const banner = container.querySelector(
      '[data-ui-element="resultMilestoneCallout"]',
    );
    expect(banner).not.toBeNull();
    expect(screen.getByText("Milestone")).toBeInTheDocument();
    expect(screen.getByText("th")).toBeInTheDocument();

    // Non-intrusive: link & dismiss button stay out of Tab order.
    expect(screen.getByText("Analysis").getAttribute("tabindex")).toBe("-1");
    const dismissBtn = screen.getByLabelText("Dismiss milestone");
    expect(dismissBtn.getAttribute("tabindex")).toBe("-1");

    // Dismissing clears the pill.
    fireEvent.click(dismissBtn);
    expect(
      container.querySelector('[data-ui-element="resultMilestoneCallout"]'),
    ).toBeNull();
  });
});
