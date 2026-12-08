import type { OverallDiagnostics } from "@monkeytype/analysis";

import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  adaptiveEngine,
  REVEAL_TARGET_ON_RESULT_STORAGE_KEY,
  type AdaptiveRunSample,
} from "../../../../src/ts/analysis/adaptive";
import {
  INSIGHT_GATE_STORAGE_KEY,
  isInsightPauseEnabled,
  resetInsightStateForTesting,
} from "../../../../src/ts/analysis/insight";
import {
  AdaptiveXRayPanel,
  computeProbeAdaptiveTrend,
} from "../../../../src/ts/components/pages/analysis/AdaptiveXRayPanel";

const diagnostics = { bottlenecks: [] } as unknown as OverallDiagnostics;

let seq = 0;
function run(
  kind: AdaptiveRunSample["kind"],
  wpm: number | null,
): AdaptiveRunSample {
  seq += 1;
  return {
    kind,
    aborted: wpm === null,
    logId: `log${seq}`,
    startedAt: seq,
    ...(wpm !== null ? { wpm, accuracy: 0.98 } : {}),
  };
}

describe("AdaptiveXRayPanel", () => {
  beforeEach(() => {
    adaptiveEngine.resetForTesting();
    resetInsightStateForTesting();
    vi.spyOn(adaptiveEngine, "focusGoalForContext").mockResolvedValue();
  });
  afterEach(() => {
    adaptiveEngine.resetForTesting();
    resetInsightStateForTesting();
    vi.restoreAllMocks();
  });

  const renderPanel = (): ReturnType<typeof render> =>
    render(() => (
      <AdaptiveXRayPanel diagnostics={diagnostics} latestLog={null} />
    ));

  it("shows the cold-start calibration badge below 5 completed runs", () => {
    vi.spyOn(adaptiveEngine, "getColdStartProgress").mockReturnValue({
      completedCount: 3,
      requiredCount: 5,
    });
    renderPanel();
    expect(
      screen.getByText(/Calibrating motor profile: 3\/5 completed runs/),
    ).toBeInTheDocument();
    expect(adaptiveEngine.focusGoalForContext).toHaveBeenCalledOnce();
  });

  it("shows the Goldilocks backoff indicator once calibrated", () => {
    vi.spyOn(adaptiveEngine, "getColdStartProgress").mockReturnValue({
      completedCount: 9,
      requiredCount: 5,
    });
    vi.spyOn(adaptiveEngine, "getGoldilocksStatus").mockReturnValue({
      effectiveP: 0.2,
      backoffActive: true,
      reason: "abort_streak",
      abortStreak: 10,
    });
    const { container } = renderPanel();
    expect(container.querySelector('[data-ui-element="coldStartBadge"]')).toBe(
      null,
    );
    expect(
      screen.getByText("Easing pressure (p = 0.20 · high abort streak)"),
    ).toBeInTheDocument();
  });

  it("renders a sparse-state message with fewer than 2 probe runs", () => {
    vi.spyOn(adaptiveEngine, "getRecentRuns").mockReturnValue([
      run("probe", 80),
      run("adaptive", 85),
    ]);
    const { container } = renderPanel();
    expect(screen.getByText(/\(1\/2 so far\)/)).toBeInTheDocument();
    expect(container.querySelector("svg[role=img]")).toBeNull();
  });

  it("renders the probe-vs-adaptive sparkline and stats when populated", () => {
    vi.spyOn(adaptiveEngine, "getRecentRuns").mockReturnValue([
      run("probe", 80),
      run("adaptive", 84),
      run("adaptive", null),
      run("probe", 90),
      run("adaptive", 88),
      run("free", 70),
    ]);
    const { container } = renderPanel();
    const svg = container.querySelector("svg[role=img]");
    expect(svg).not.toBeNull();
    expect(svg?.querySelectorAll("polyline")).toHaveLength(2);
    const trend = container.querySelector(
      '[data-ui-element="probeAdaptiveTrend"]',
    );
    expect(trend?.textContent).toContain("85.0"); // probe avg
    expect(trend?.textContent).toContain("86.0"); // adaptive avg
    expect(trend?.textContent).toContain("0.0%"); // probe abort %
    expect(trend?.textContent).toContain("33.3%"); // adaptive abort %
  });

  it("computeProbeAdaptiveTrend ignores free runs", () => {
    const t = computeProbeAdaptiveTrend([run("free", 99), run("probe", 50)]);
    expect(t.points).toEqual([{ kind: "probe", wpm: 50 }]);
    expect(t.adaptive.avgWpm).toBeNull();
  });

  it("toggles Reveal target on result (default off) and persists it", () => {
    renderPanel();
    const toggle = screen.getByRole("switch", {
      name: "Reveal target and flaw rank on result screen",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(adaptiveEngine.isRevealTargetOnResult()).toBe(true);
    expect(
      window.localStorage.getItem(REVEAL_TARGET_ON_RESULT_STORAGE_KEY),
    ).toBe("true");
  });

  it("toggles 3s insight pause (default ON) and persists OFF cleanly", () => {
    renderPanel();
    expect(
      screen.getByText("Pause Tab for 3s on rare high-signal motor insights"),
    ).toBeInTheDocument();

    const toggle = screen.getByRole("switch", { name: "3s insight pause" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(isInsightPauseEnabled()).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(isInsightPauseEnabled()).toBe(false);

    const stored = JSON.parse(
      window.localStorage.getItem(INSIGHT_GATE_STORAGE_KEY) ?? "{}",
    ) as { pauseEnabled?: boolean };
    expect(stored.pauseEnabled).toBe(false);
  });
});
