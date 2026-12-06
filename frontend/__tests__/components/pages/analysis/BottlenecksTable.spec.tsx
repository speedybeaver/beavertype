import type { BottleneckItem, PrimaryCause } from "@monkeytype/analysis";

import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

import { BottlenecksTable } from "../../../../src/ts/components/pages/analysis/BottlenecksTable";

function makeBottleneck(
  overrides: Partial<BottleneckItem> & {
    transition: string;
    primaryCause: PrimaryCause;
  },
): BottleneckItem {
  return {
    isWordBoundary: false,
    biomechanicalClass: "same-hand-roll",
    classificationSource: "empirical",
    rawN: 25,
    weightedN: 25,
    meanIkiMs: 110,
    geometricMeanIkiMs: 105,
    errorRate: 0.04,
    meanRecoveryMs: 320,
    effectiveCostMs: 122.8,
    ceilingMs: 75,
    slackMs: 47.8,
    frequencyShare: 0.03,
    rolloverRatio: 0.4,
    meanFlightMs: 12,
    msPerWordSaved: 7.2,
    estimatedWpmGain: 1.4,
    wpmGainLow: 0.9,
    wpmGainHigh: 1.9,
    confidence: "high",
    featureKind: "bigram",
    ...overrides,
  };
}

describe("BottlenecksTable", () => {
  it("renders plain-English primaryCause badges, chunk badges, and lazy 0.3x Replay triggers", () => {
    const onReplayFeature = vi.fn();
    const items: BottleneckItem[] = [
      makeBottleneck({
        transition: "ce",
        biomechanicalClass: "same-finger",
        primaryCause: "hop",
      }),
      makeBottleneck({
        transition: "th",
        primaryCause: "rollover_race",
      }),
      makeBottleneck({
        transition: "he",
        primaryCause: "upstream_drag",
      }),
      makeBottleneck({
        transition: "e␣",
        isWordBoundary: true,
        biomechanicalClass: "word-boundary",
        featureKind: "boundary",
        primaryCause: "boundary_race",
      }),
      makeBottleneck({
        transition: "in",
        primaryCause: "skip",
      }),
      makeBottleneck({
        transition: "ing",
        featureKind: "chunk",
        primaryCause: "hesitation",
        superAdditiveMs: 18.5,
        rolloverRatio: null,
        meanFlightMs: null,
      }),
    ];

    const { container } = render(() => (
      <BottlenecksTable
        bottlenecks={items}
        collapsedTransitions={{}}
        usingGoalWordlist={false}
        hasAnyLogsOverall={true}
        isGoalFiltered={false}
        onShowAllLogs={vi.fn()}
        onReplayFeature={onReplayFeature}
      />
    ));

    expect(screen.getByText("Same-finger hop")).toBeInTheDocument();
    expect(screen.getByText("Rollover race")).toBeInTheDocument();
    expect(screen.getByText("Upstream drag")).toBeInTheDocument();
    expect(screen.getByText("Word-boundary race")).toBeInTheDocument();
    expect(screen.getByText("Light tap / skip")).toBeInTheDocument();
    expect(screen.getByText("Hesitation")).toBeInTheDocument();

    // Chunk row displays subtle "chunk" badge and super-additive ms.
    const chunkBadge = container.querySelector('[data-feature-kind="chunk"]');
    expect(chunkBadge).not.toBeNull();
    expect(chunkBadge?.textContent).toBe("chunk");
    expect(screen.getByText(/super-add \+18\.5 ms/)).toBeInTheDocument();

    // Replay is lazy: never called on mount, fires with exact feature on click.
    expect(onReplayFeature).not.toHaveBeenCalled();
    const ceReplayBtn = screen.getByLabelText("0.3x replay for ce");
    expect(ceReplayBtn.textContent).toContain("▶ 0.3x Replay");
    fireEvent.click(ceReplayBtn);
    expect(onReplayFeature).toHaveBeenCalledTimes(1);
    expect(onReplayFeature).toHaveBeenCalledWith("ce");

    const chunkReplayBtn = screen.getByLabelText("0.3x replay for ing");
    fireEvent.click(chunkReplayBtn);
    expect(onReplayFeature).toHaveBeenCalledWith("ing");
  });
});
