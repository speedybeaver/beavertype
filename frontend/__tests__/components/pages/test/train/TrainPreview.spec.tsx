import type { SkillCandidate } from "@monkeytype/analysis";

import { render } from "@solidjs/testing-library";
import { onCleanup } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { QuestHandCanvasProps } from "../../../../../src/ts/components/hands/QuestHandCanvas";

import {
  reloadTrainingStateForTesting,
  TRAINING_STATE_STORAGE_KEY,
} from "../../../../../src/ts/analysis/trainingState";
import {
  collapsePreview,
  ensureSkillQueued,
  initTrainSession,
  resetPreviewForNewRun,
  resetTrainSessionForTesting,
} from "../../../../../src/ts/analysis/trainSession";
import { TrainPreview } from "../../../../../src/ts/components/pages/test/train/TrainPreview";

const canvases = vi.hoisted(() => ({
  created: [] as QuestHandCanvasProps[],
  disposed: 0,
}));
vi.mock("../../../../../src/ts/components/hands/QuestHandCanvas", () => ({
  QuestHandCanvas: (props: QuestHandCanvasProps) => {
    canvases.created.push(props);
    onCleanup(() => (canvases.disposed += 1));
    return <div data-testid="hands"></div>;
  },
}));

const candidate = (feature: string): SkillCandidate => ({
  feature,
  carrierWords: ["hold", "the"],
  cause: "order_error",
  transitionClass: "cross-hand",
  effectiveCostMs: 140,
  errorRate: 0.3,
  cleanN: 40,
});

describe("TrainPreview", () => {
  beforeEach(() => {
    canvases.created = [];
    canvases.disposed = 0;
    window.localStorage.removeItem(TRAINING_STATE_STORAGE_KEY);
    reloadTrainingStateForTesting();
    resetTrainSessionForTesting("train");
    const target = candidate("ld");
    ensureSkillQueued(target, [target, candidate("th")]);
    initTrainSession({ force: true });
  });

  it("plays the timing strip's presses on the 3D hands", () => {
    const { getByTestId } = render(() => <TrainPreview />);
    expect(getByTestId("hands").parentElement).toHaveAttribute(
      "data-ui-element",
      "handCanvasSlot",
    );
    const [props] = canvases.created as [QuestHandCanvasProps];
    expect(props.active).toBe(true);
    expect(props.fallback).toBeNull();
    expect(props.fingerModel?.keys["KeyL"]?.finger).toBe("R4");
    expect(props.didPresses.map((p) => p.code)).toEqual(["KeyL", "KeyD"]);
    expect(props.shouldPresses).toEqual([
      { code: "KeyL", t: 0, d: 72 },
      { code: "KeyD", t: expect.any(Number), d: 72 },
    ]);
  });

  it("keeps one canvas across runs and pauses it while typing", () => {
    const { queryByTestId, unmount } = render(() => <TrainPreview />);
    const [props] = canvases.created as [QuestHandCanvasProps];
    for (let run = 0; run < 3; run += 1) {
      collapsePreview();
      expect(queryByTestId("hands")).toBeNull();
      expect(props.active).toBe(false);
      resetPreviewForNewRun();
      expect(queryByTestId("hands")).not.toBeNull();
      expect(props.active).toBe(true);
    }
    expect(canvases.created).toHaveLength(1);
    expect(canvases.disposed).toBe(0);
    unmount();
    expect(canvases.disposed).toBe(1);
  });
});
