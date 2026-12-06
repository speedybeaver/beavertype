import type { EmpiricalFingerGraph } from "@monkeytype/analysis";

import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

import { EmpiricalHandMap } from "../../../../src/ts/components/pages/analysis/EmpiricalHandMap";

function makeGraph(): EmpiricalFingerGraph {
  return {
    cliques: [
      {
        id: "KeyC+KeyE",
        codes: ["KeyC", "KeyE"],
        confidence: "high",
        meanFlightMs: 62,
      },
      {
        id: "KeyR+KeyT",
        codes: ["KeyR", "KeyT"],
        confidence: "medium",
        meanFlightMs: 44,
      },
    ],
    keyToClique: {
      KeyC: "KeyC+KeyE",
      KeyE: "KeyC+KeyE",
      KeyR: "KeyR+KeyT",
      KeyT: "KeyR+KeyT",
    },
    collisions: [
      {
        fromCode: "KeyC",
        toCode: "KeyE",
        rolloverRatio: 0,
        pRoll: 0.08,
        meanFlightMs: 68,
        rolloverN: 15,
        confidence: "high",
        estimatedWpmTax: 1.2,
        cliqueId: "KeyC+KeyE",
      },
      {
        fromCode: "KeyR",
        toCode: "KeyT",
        rolloverRatio: 0.05,
        pRoll: 0.12,
        meanFlightMs: 45,
        rolloverN: 12,
        confidence: "high",
        estimatedWpmTax: 0.65,
        cliqueId: "KeyR+KeyT",
      },
      {
        fromCode: "KeyD",
        toCode: "KeyE",
        rolloverRatio: 0,
        pRoll: 0.1,
        meanFlightMs: 52,
        rolloverN: 10,
        confidence: "high",
        estimatedWpmTax: 0.45,
        cliqueId: null,
      },
      {
        fromCode: "KeyU",
        toCode: "KeyN",
        rolloverRatio: 0,
        pRoll: 0.12,
        meanFlightMs: 38,
        rolloverN: 8,
        confidence: "medium",
        estimatedWpmTax: 0.35,
        cliqueId: null,
      },
      {
        fromCode: "KeyJ",
        toCode: "KeyM",
        rolloverRatio: 0,
        pRoll: 0.14,
        meanFlightMs: 30,
        rolloverN: 6,
        confidence: "medium",
        estimatedWpmTax: 0.15,
        cliqueId: null,
      },
    ],
    directionalCollisions: [
      {
        fromCode: "KeyD",
        toCode: "KeyE",
        forwardRolloverRatio: 0,
        forwardFlightMs: 52,
        reverseRolloverRatio: 0.6,
        reverseFlightMs: -12,
        confidence: "high",
        estimatedWpmTax: 0.45,
      },
    ],
  };
}

describe("EmpiricalHandMap", () => {
  it("renders collapsed by default with rollover-timing caption and empty state when sparse", () => {
    const emptyGraph: EmpiricalFingerGraph = {
      collisions: [],
      cliques: [],
      keyToClique: {},
      directionalCollisions: [],
    };
    const { container } = render(() => (
      <EmpiricalHandMap
        graph={emptyGraph}
        keyLabels={{ KeyE: "e", KeyD: "d" }}
        hasEnoughData={false}
      />
    ));

    expect(screen.getByText("Empirical Hand Map")).toBeInTheDocument();
    expect(
      screen.getByText(/inferred purely from your rollover timing/i),
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-ui-element="empiricalHandMapEmpty"]'),
    ).toBeNull();

    // Expand card -> sparse state shown.
    fireEvent.click(screen.getByText("Show Map"));
    expect(
      container.querySelector('[data-ui-element="empiricalHandMapEmpty"]'),
    ).not.toBeNull();
    expect(
      screen.getByText("Not enough rollover samples yet"),
    ).toBeInTheDocument();
  });

  it("renders cliques, top 3 high-cost collision arrows, directional insights, and replay callback", () => {
    const onReplayPair = vi.fn();
    const { container } = render(() => (
      <EmpiricalHandMap
        graph={makeGraph()}
        keyLabels={{
          KeyC: "c",
          KeyD: "d",
          KeyE: "e",
          KeyR: "r",
          KeyT: "t",
          KeyU: "u",
          KeyN: "n",
        }}
        hasEnoughData={true}
        defaultOpen={true}
        onReplayPair={onReplayPair}
      />
    ));

    // Clustered keys carry empirical clique IDs; unclustered keys stay neutral.
    expect(
      container
        .querySelector('[data-key-code="KeyC"]')
        ?.getAttribute("data-clique-id"),
    ).toBe("KeyC+KeyE");
    expect(
      container
        .querySelector('[data-key-code="KeyA"]')
        ?.getAttribute("data-clique-id"),
    ).toBe("");

    // Only top 3 high-cost collisions (>= 0.3 WPM tax) get directed arrow overlays.
    const edges = container.querySelectorAll("[data-collision-edge]");
    expect(edges.length).toBe(3);
    expect(
      container.querySelector('[data-collision-edge="KeyC->KeyE"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-collision-edge="KeyR->KeyT"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-collision-edge="KeyD->KeyE"]'),
    ).not.toBeNull();
    // 4th collision and sub-0.3 collision are excluded from arrow overlays.
    expect(
      container.querySelector('[data-collision-edge="KeyU->KeyN"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-collision-edge="KeyJ->KeyM"]'),
    ).toBeNull();

    // Plain-English directional collision insight.
    expect(
      screen.getByText(
        "You roll E → D 60% of the time, but D → E collides (0%)",
      ),
    ).toBeInTheDocument();

    // Clicking the first collision's replay button invokes onReplayPair("ce").
    const replayBtns = screen.getAllByText(/0\.3x/);
    fireEvent.click(replayBtns[0] as Element);
    expect(onReplayPair).toHaveBeenCalledWith("ce");
  });
});
