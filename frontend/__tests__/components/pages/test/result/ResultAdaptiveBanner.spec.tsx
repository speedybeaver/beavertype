import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adaptiveEngine } from "../../../../../src/ts/analysis/adaptive";
import { ResultAdaptiveBanner } from "../../../../../src/ts/components/pages/test/result/ResultAdaptiveBanner";

describe("ResultAdaptiveBanner", () => {
  beforeEach(() => adaptiveEngine.resetForTesting());
  afterEach(() => {
    adaptiveEngine.resetForTesting();
    vi.restoreAllMocks();
  });

  const summary = {
    kind: "adaptive" as const,
    p: 0.35,
    targets: [
      { transition: "ver", rank: 1, estimatedWpmGain: 2 },
      { transition: "ld", rank: 3, estimatedWpmGain: 1 },
    ],
  };

  it("is silent by default", () => {
    vi.spyOn(adaptiveEngine, "getLastTestTargetSummary").mockReturnValue(
      summary,
    );
    const { container } = render(() => <ResultAdaptiveBanner />);
    expect(container.innerHTML).toBe("");
  });

  it("shows a dismissible CNS-fatigue nudge when fatigued", () => {
    vi.spyOn(adaptiveEngine, "getCnsFatigueStatus").mockReturnValue({
      fatigued: true,
      reason: "abort_streak",
    });
    const { container } = render(() => <ResultAdaptiveBanner />);
    expect(screen.getByText(/Motor tilt detected/)).toBeInTheDocument();
    const btn = screen.getByLabelText("Dismiss break nudge");
    expect(btn.getAttribute("tabindex")).toBe("-1");
    fireEvent.click(btn);
    expect(
      container.querySelector('[data-ui-element="resultCnsNudge"]'),
    ).toBeNull();
    expect(adaptiveEngine.isCnsNudgeDismissed()).toBe(true);
  });

  it("shows the target & rank pill only when Reveal target is enabled", () => {
    vi.spyOn(adaptiveEngine, "getLastTestTargetSummary").mockReturnValue(
      summary,
    );
    const { container } = render(() => <ResultAdaptiveBanner />);
    const pill = (): Element | null =>
      container.querySelector('[data-ui-element="resultTargetPill"]');
    expect(pill()).toBeNull();
    adaptiveEngine.setRevealTargetOnResult(true);
    expect(pill()?.textContent).toBe("Adaptive (p=0.35):ver (#1),ld (#3)");
  });

  it("labels probe runs as a silent baseline", () => {
    adaptiveEngine.setRevealTargetOnResult(true);
    vi.spyOn(adaptiveEngine, "getLastTestTargetSummary").mockReturnValue({
      kind: "probe",
      p: 0,
      targets: [],
    });
    render(() => <ResultAdaptiveBanner />);
    expect(
      screen.getByText("Silent probe (unbiased baseline)"),
    ).toBeInTheDocument();
  });
});
