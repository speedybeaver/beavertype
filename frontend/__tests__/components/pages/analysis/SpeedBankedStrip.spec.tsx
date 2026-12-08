import { render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import { adaptiveEngine } from "../../../../src/ts/analysis/adaptive";
import { SpeedBankedStrip } from "../../../../src/ts/components/pages/analysis/SpeedBankedStrip";

describe("SpeedBankedStrip", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the banked total and each conquered bottleneck", () => {
    const spy = vi.spyOn(adaptiveEngine, "getSpeedBankedHistory");
    spy.mockReturnValue({
      totalWpmBanked: 3.4,
      history: [
        {
          id: "b:er",
          transition: "er",
          previousCostMs: 110,
          currentCostMs: 74,
          previousErrorRate: 0.093,
          currentErrorRate: 0.035,
          wpmGain: 0.55,
          celebratedAt: 2,
        },
        {
          id: "a:␣w",
          transition: "␣w",
          previousCostMs: 140,
          currentCostMs: 120,
          wpmGain: 2.85,
          celebratedAt: 1,
        },
      ],
    });
    const { container } = render(() => <SpeedBankedStrip goalKey="g" />);
    expect(spy).toHaveBeenCalledWith("g");
    expect(screen.getByText("+3.40 WPM")).toBeInTheDocument();
    const items = container.querySelectorAll("li");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("E → R");
    expect(items[0]?.textContent).toContain("110→74ms");
    expect(items[0]?.textContent).toContain("err 9.3%→3.5%");
    expect(items[0]?.textContent).toContain("+0.55");
    expect(items[1]?.textContent).toContain("␣ → W");
    expect(items[1]?.textContent).not.toContain("err");
  });

  it("shows a calm empty state before anything is banked", () => {
    vi.spyOn(adaptiveEngine, "getSpeedBankedHistory").mockReturnValue({
      totalWpmBanked: 0,
      history: [],
    });
    const { container } = render(() => <SpeedBankedStrip goalKey={null} />);
    expect(screen.getByText("+0.00 WPM")).toBeInTheDocument();
    expect(
      screen.getByText(/Conquer your first bottleneck/),
    ).toBeInTheDocument();
    expect(container.querySelector("li")).toBeNull();
  });
});
