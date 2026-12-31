import { createMemo, JSXElement } from "solid-js";

import {
  getDidVsShouldData,
  isPreviewCollapsed,
  type TimingBar,
} from "../../../../analysis/trainSession";
import {
  QuestHandCanvas,
  type QuestHandCanvasProps,
} from "../../../hands/QuestHandCanvas";
import { DidVsShouldPreview } from "./DidVsShouldPreview";

const toPresses = (
  bars: readonly TimingBar[] | undefined,
): QuestHandCanvasProps["didPresses"] =>
  (bars ?? []).map(({ code, startMs, holdMs }) => ({
    code,
    t: startMs,
    d: holdMs,
  }));

/** The timing preview with the 3D hands on top, where the browser can show them. */
export function TrainPreview(): JSXElement {
  const data = createMemo(() => getDidVsShouldData());
  const didPresses = createMemo(() => toPresses(data()?.didBars));
  const shouldPresses = createMemo(() => toPresses(data()?.shouldBars));

  // Created once out here, not inline in the prop: the preview reads the slot
  // twice and unmounts on every first keystroke, and each new canvas would
  // build a WebGL context. This way a collapse only pauses it.
  const hands = (
    <QuestHandCanvas
      didPresses={didPresses()}
      shouldPresses={shouldPresses()}
      fingerModel={data()?.fingerModel ?? null}
      active={data() !== null && !isPreviewCollapsed()}
      fallback={null}
    />
  );
  return <DidVsShouldPreview handCanvas={hands} />;
}
