import type { SkillCandidate } from "@monkeytype/analysis";

import { fireEvent, render } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it } from "vitest";

import {
  getTrainingState,
  reloadTrainingStateForTesting,
  TRAINING_STATE_STORAGE_KEY,
} from "../../../../../src/ts/analysis/trainingState";
import {
  collapsePreview,
  ensureSkillQueued,
  initTrainSession,
  LANDING_MODE_STORAGE_KEY,
  resetTrainSessionForTesting,
} from "../../../../../src/ts/analysis/trainSession";
import { DidVsShouldPreview } from "../../../../../src/ts/components/pages/test/train/DidVsShouldPreview";

function seedSkill(): void {
  const target: SkillCandidate = {
    feature: "ld",
    carrierWords: ["hold", "old", "could"],
    cause: "order_error",
    transitionClass: "cross-hand",
    effectiveCostMs: 140,
    errorRate: 0.3,
    cleanN: 40,
  };
  const control: SkillCandidate = {
    feature: "th",
    carrierWords: ["the", "that", "them"],
    cause: "mechanical",
    transitionClass: "cross-hand",
    effectiveCostMs: 135,
    errorRate: 0.1,
    cleanN: 40,
  };
  ensureSkillQueued(target, [target, control], { now: Date.now() });
  initTrainSession({ now: Date.now(), force: true });
}

describe("DidVsShouldPreview", () => {
  beforeEach(() => {
    window.localStorage.removeItem(LANDING_MODE_STORAGE_KEY);
    window.localStorage.removeItem(TRAINING_STATE_STORAGE_KEY);
    reloadTrainingStateForTesting();
    resetTrainSessionForTesting("train");
    seedSkill();
  });

  it("renders DID and SHOULD timing lanes, local ANSI cluster, and optional handCanvas slot", () => {
    const { getByTestId, queryByText, container } = render(() => (
      <DidVsShouldPreview
        handCanvas={<div data-testid="mock-hand-canvas">3D Hands</div>}
      />
    ));

    expect(
      container.querySelector('[data-ui-element="didTimingLane"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-ui-element="shouldTimingLane"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-ui-element="localAnsiCluster"]'),
    ).not.toBeNull();
    expect(queryByText("you already do this 7 in 10")).not.toBeNull();
    expect(getByTestId("mock-hand-canvas")).not.toBeNull();
  });

  it("collapses immediately on first keystroke", () => {
    const { container } = render(() => <DidVsShouldPreview />);
    expect(
      container.querySelector('[data-ui-element="didVsShouldPreview"]'),
    ).not.toBeNull();

    collapsePreview();
    expect(
      container.querySelector('[data-ui-element="didVsShouldPreview"]'),
    ).toBeNull();
  });

  it("updates trainingState.fingerOverrides via 1-click Wrong finger picker", () => {
    const { container } = render(() => <DidVsShouldPreview />);
    const toggle = container.querySelector(
      '[data-ui-element="wrongFingerButton"]',
    ) as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    fireEvent.click(toggle);

    const fingerBtn = container.querySelector(
      '[data-finger="R3"]',
    ) as HTMLButtonElement;
    expect(fingerBtn).not.toBeNull();
    fireEvent.click(fingerBtn);

    expect(getTrainingState().fingerOverrides["KeyL"]).toBe("R3");
  });
});
