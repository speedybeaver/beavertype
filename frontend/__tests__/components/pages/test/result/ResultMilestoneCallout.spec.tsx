import type { JSXElement } from "solid-js";

import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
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
import {
  COLLISION_CALLOUT_SEEN_STORAGE_KEY,
  resetCollisionCalloutForTesting,
  ResultMilestoneCallout,
  type CollisionReplayPayload,
} from "../../../../../src/ts/components/pages/test/result/ResultMilestoneCallout";
import { setIsScreenshotting } from "../../../../../src/ts/states/core";
import * as JSONData from "../../../../../src/ts/utils/json-data";

describe("ResultMilestoneCallout", () => {
  beforeEach(async () => {
    adaptiveEngine.resetForTesting();
    resetCollisionCalloutForTesting();
    setIsScreenshotting(false);
    await analysisStorage.clearAll();
    vi.spyOn(JSONData, "getLanguage").mockResolvedValue({
      name: "english",
      words: ["the", "end", "now", "that", "then"],
    });
  });

  afterEach(async () => {
    adaptiveEngine.resetForTesting();
    resetCollisionCalloutForTesting();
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

  it("shows a non-blocking high-confidence collision callout once per session and triggers lazy replay", async () => {
    const now = Date.now();
    // Build a log with a clean, costly same-finger hop on c->e (flight +115ms, 0% rollover)
    // alongside fast overlapping pairs so c->e carries >= 0.5 WPM tax with high confidence (>=10 samples).
    const makeCollisionLog = (idx: number): RawLogV1_1 => ({
      v: "1.1",
      logId: `01JDM9Z6N3K8Q7M4W2P9V2C0${String(idx).padStart(2, "0")}`,
      aborted: false,
      startedAt: now + idx * 1000,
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
        id: "goal_collision",
        mode: "words",
        mode2: 10,
        language: "english",
        layout: "qwerty",
        kind: "peak",
      },
      target: "ce ce ce",
      events: [
        { t: 0, d: 45, code: "KeyC", key: "c" },
        { t: 160, d: 45, code: "KeyE", key: "e" },
        { t: 195, d: 45, code: "Space", key: " " },
        { t: 230, d: 45, code: "KeyC", key: "c" },
        { t: 390, d: 45, code: "KeyE", key: "e" },
        { t: 425, d: 45, code: "Space", key: " " },
        { t: 460, d: 45, code: "KeyC", key: "c" },
        { t: 620, d: 45, code: "KeyE", key: "e" },
      ],
    });

    for (let i = 0; i < 5; i += 1) {
      await analysisStorage.saveLog(makeCollisionLog(i));
    }

    const onReplayCollision =
      vi.fn<(payload: CollisionReplayPayload) => void>();
    const { container, unmount } = render(() => (
      <ResultMilestoneCallout onReplayCollision={onReplayCollision} />
    ));

    await waitFor(() => {
      const callout = container.querySelector(
        '[data-ui-element="resultCollisionCallout"]',
      );
      expect(callout).not.toBeNull();
    });

    expect(screen.getByText(/Same-finger hop on/)).toBeInTheDocument();
    expect(screen.getByText(/c→e/)).toBeInTheDocument();
    expect(screen.getByText(/WPM upside/)).toBeInTheDocument();

    // Non-blocking: all interactive elements stay out of Tab order.
    const watchBtn = screen.getByText("Watch 0.3x replay →");
    const dismissBtn = screen.getByLabelText("Dismiss collision callout");
    expect(watchBtn.getAttribute("tabindex")).toBe("-1");
    expect(dismissBtn.getAttribute("tabindex")).toBe("-1");

    // Persisted in localStorage so the same collision isn't repeated across sessions.
    const stored = JSON.parse(
      window.localStorage.getItem(COLLISION_CALLOUT_SEEN_STORAGE_KEY) ?? "[]",
    ) as string[];
    expect(stored).toContain("KeyC->KeyE");

    // Clicking "Watch 0.3x replay →" lazily extracts a real CutsceneClip.
    fireEvent.click(watchBtn);
    await waitFor(() => {
      expect(onReplayCollision).toHaveBeenCalledTimes(1);
    });
    const payload = onReplayCollision.mock.calls[0]?.[0];
    expect(payload?.clip.feature).toBe("ce");
    expect(payload?.clip.events.length).toBeGreaterThanOrEqual(2);

    // Dismiss clears the pill.
    fireEvent.click(dismissBtn);
    expect(
      container.querySelector('[data-ui-element="resultCollisionCallout"]'),
    ).toBeNull();

    // Subsequent test mounts in the same session stay silent (max 1/session).
    unmount();
    const second = render(() => (
      <ResultMilestoneCallout onReplayCollision={onReplayCollision} />
    ));
    await waitFor(() => {
      expect(
        second.container.querySelector(
          '[data-ui-element="resultCollisionCallout"]',
        ),
      ).toBeNull();
    });
  });
});
