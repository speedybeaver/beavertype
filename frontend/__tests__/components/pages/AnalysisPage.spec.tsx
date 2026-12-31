import type { RawLogV1_1 } from "@monkeytype/analysis";

import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADAPTIVE_ENABLED_STORAGE_KEY,
  adaptiveEngine,
} from "../../../src/ts/analysis/adaptive";
import {
  resetGoalsStoreForTesting,
  setActiveGoalId,
} from "../../../src/ts/analysis/goals";
import { analysisStorage } from "../../../src/ts/analysis/storage";
import { generateUlid } from "../../../src/ts/analysis/ulid";
import { AnalysisPage } from "../../../src/ts/components/pages/analysis/AnalysisPage";
import * as JSONData from "../../../src/ts/utils/json-data";

function makeLogWithError(): RawLogV1_1 {
  return {
    v: "1.1",
    logId: generateUlid(1795900000000),
    aborted: false,
    startedAt: 1795900000000,
    appVersion: "26.43.0",
    clock: "event.timeStamp",
    previewMs: 250.4,
    platform: "mac",
    settings: {
      stopOnError: "off",
      blindMode: false,
      lazyMode: false,
      emulatedLayout: null,
      source: "free",
    },
    goal: {
      mode: "words",
      mode2: 10,
      language: "english",
      layout: "qwerty",
      kind: "peak",
    },
    target: "the end now",
    events: [
      { t: 0, d: 55, code: "KeyT", key: "t" },
      // Transpose "he" -> "eh"
      { t: 55, d: 50, code: "KeyE", key: "e" },
      { t: 85, d: 52, code: "KeyH", key: "h" },
      { t: 145, d: 48, code: "Space", key: " " },
      { t: 210, d: 50, code: "KeyE", key: "e" },
      { t: 265, d: 54, code: "KeyN", key: "n" },
      { t: 325, d: 58, code: "KeyD", key: "d" },
    ],
  };
}

async function openRawTelemetry(): Promise<void> {
  fireEvent.click(await screen.findByText(/^Raw telemetry/));
}

describe("AnalysisPage", () => {
  beforeEach(async () => {
    vi.spyOn(JSONData, "getLanguage").mockResolvedValue({
      name: "english",
      words: ["the", "end", "now", "later"],
    });
    resetGoalsStoreForTesting();
    adaptiveEngine.resetForTesting();
    await analysisStorage.clearAll();
  });

  afterEach(async () => {
    await analysisStorage.clearAll();
    adaptiveEngine.resetForTesting();
    resetGoalsStoreForTesting();
    vi.restoreAllMocks();
  });

  it("keeps the bottlenecks and raw trace inspector in the telemetry drawer", async () => {
    const log = makeLogWithError();
    await analysisStorage.saveLog(log);

    const { container } = render(() => <AnalysisPage />);
    // Switch to All logs so the untagged sample log is shown
    setActiveGoalId(null);
    await openRawTelemetry();

    await waitFor(() => {
      expect(screen.getByText("Top Bottlenecks")).toBeInTheDocument();
      expect(
        screen.getByText("Raw Keystroke Trace Inspector"),
      ).toBeInTheDocument();
      expect(screen.getByText("the end now")).toBeInTheDocument();
    });

    // Click the log row to open the raw keystroke trace inspector
    fireEvent.click(screen.getByText("the end now"));

    await waitFor(() => {
      expect(screen.getByText(log.logId)).toBeInTheDocument();
      expect(screen.getByText("Raw JSON")).toBeInTheDocument();
    });

    // Toggle raw JSON view
    fireEvent.click(screen.getByText("Raw JSON"));
    await waitFor(() => {
      expect(screen.getByText("RawLogV1_1 JSON")).toBeInTheDocument();
    });

    // Clicking a word button in TraceInspector opens KeycapCutsceneModal via extractWordCutsceneClip.
    const wordBtn = container.querySelector('[data-trace-word-index="0"]');
    expect(wordBtn).not.toBeNull();
    fireEvent.click(wordBtn as Element);
    await waitFor(() => {
      expect(screen.getByText("Keycap Cutscene")).toBeInTheDocument();
    });

    // Escape dismisses cutscene modal immediately.
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
    );
    await waitFor(() => {
      expect(screen.queryByText("Keycap Cutscene")).not.toBeInTheDocument();
    });
  });

  it("mounts EmpiricalHandMap and extracts cutscenes lazily on bottleneck replay click", async () => {
    const log = makeLogWithError();
    await analysisStorage.saveLog(log);

    const { container } = render(() => <AnalysisPage />);
    setActiveGoalId(null);
    await openRawTelemetry();

    await waitFor(() => {
      expect(screen.getByText("Empirical Hand Map")).toBeInTheDocument();
      expect(screen.getAllByText("▶ 0.3x Replay").length).toBeGreaterThan(0);
    });

    // Modal is never open on mount.
    expect(
      container.querySelector('[data-ui-element="keycapCutsceneModal"]'),
    ).toBeNull();

    // Clicking a bottleneck row's 0.3x Replay lazily extracts clip and opens modal.
    const replayButtons = screen.getAllByText("▶ 0.3x Replay");
    fireEvent.click(replayButtons[0] as Element);

    await waitFor(() => {
      expect(
        container.querySelector('[data-ui-element="keycapCutsceneModal"]'),
      ).not.toBeNull();
    });
  });

  it("renders boundary medians, default-on adaptive toggle, and opt-in X-Ray breakdown", async () => {
    const adaptiveLog: RawLogV1_1 = {
      ...makeLogWithError(),
      adaptive: {
        kind: "adaptive",
        policyVersion: "d1.0",
        p: 0.4,
        targets: ["he", "␣e"],
      },
    };
    await analysisStorage.saveLog(adaptiveLog);

    const { container } = render(() => <AnalysisPage />);
    setActiveGoalId(null);
    await openRawTelemetry();

    await waitFor(() => {
      expect(screen.getByText("Adaptive Engine")).toBeInTheDocument();
      expect(screen.getByText("Adaptive: ON")).toBeInTheDocument();
      expect(screen.getByText("Show X-Ray")).toBeInTheDocument();
    });

    // Boundary medians (wordStartMedianMs / wordEndMedianMs) are surfaced in SummaryStrip.
    const mediansEl = container.querySelector(
      '[data-ui-element="boundaryMedians"]',
    );
    expect(mediansEl).not.toBeNull();
    expect(mediansEl?.textContent).toContain("start");
    expect(mediansEl?.textContent).toContain("end");

    // X-Ray is opt-in (collapsed by default).
    expect(screen.queryByText("Current Session Lock")).not.toBeInTheDocument();

    // Explicit opt-out persists "false", then flip back ON.
    const adaptiveSwitch = screen.getByRole("switch", {
      name: "Toggle adaptive word selection",
    });
    fireEvent.click(adaptiveSwitch);
    await waitFor(() => {
      expect(screen.getByText("Adaptive: OFF")).toBeInTheDocument();
    });
    expect(window.localStorage.getItem(ADAPTIVE_ENABLED_STORAGE_KEY)).toBe(
      "false",
    );
    fireEvent.click(adaptiveSwitch);
    await waitFor(() => {
      expect(screen.getByText("Adaptive: ON")).toBeInTheDocument();
    });
    expect(window.localStorage.getItem(ADAPTIVE_ENABLED_STORAGE_KEY)).toBe(
      "true",
    );

    // Open opt-in X-Ray panel and verify lock + last test adaptive breakdown.
    fireEvent.click(screen.getByText("Show X-Ray"));
    await waitFor(() => {
      expect(screen.getByText("Current Session Lock")).toBeInTheDocument();
      expect(
        screen.getByText("Last Test Adaptive Breakdown"),
      ).toBeInTheDocument();
      expect(screen.getByText("p = 0.40")).toBeInTheDocument();
      expect(screen.getByText("policy d1.0")).toBeInTheDocument();
      expect(
        screen.getByText("Targeted transitions & why:"),
      ).toBeInTheDocument();
    });
  });
});
