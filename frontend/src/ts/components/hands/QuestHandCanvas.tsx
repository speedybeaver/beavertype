import type { FingerId, PersonalFingerModel } from "@monkeytype/analysis";

import {
  createMemo,
  createSignal,
  ErrorBoundary,
  JSXElement,
  lazy,
  Show,
  Suspense,
} from "solid-js";

import { prefersReducedMotion } from "../../utils/misc";

/** A key press; `finger` overrides what the finger model says. Times in ms. */
type Press = {
  code: string;
  t: number;
  /** Hold time, null when the release was never seen. */
  d: number | null;
  finger?: FingerId;
};

export type QuestHandCanvasProps = {
  didPresses: readonly Press[];
  shouldPresses: readonly Press[];
  fingerModel: PersonalFingerModel | null;
  /** False pauses the loop and keeps the last frame; the WebGL context stays. */
  active: boolean;
  mode?: "did_vs_should" | "should_only";
  /** Shown while loading, with reduced motion, and where WebGL2 is missing. */
  fallback?: JSXElement;
  /** Calibration overrides, used by /dev/hands. */
  tuning?: {
    /** Degrees above the keyboard plane; 90 looks straight down. */
    cameraPitch?: number;
    /** Metres above the key tops. */
    wristHeight?: number;
    /** Playback speed, 0.3 by default. */
    speed?: number;
  };
};

// Behind a dynamic import so three.js never joins the entry chunk.
const Inner = lazy(async () => import("./QuestHandCanvasInner"));

let webgl2Support: boolean | undefined;
function supportsWebgl2(): boolean {
  if (webgl2Support !== undefined) return webgl2Support;
  if (typeof WebGL2RenderingContext === "undefined") {
    webgl2Support = false;
    return false;
  }
  const probe = document.createElement("canvas").getContext("webgl2");
  probe?.getExtension("WEBGL_lose_context")?.loseContext();
  webgl2Support = probe !== null;
  return webgl2Support;
}

/**
 * Translucent hands typing on a small keyboard: `shouldPresses` in the theme's
 * main colour, `didPresses` as an error-coloured ghost where they differ.
 * three.js and the hand models download the first time `active` turns true.
 */
export function QuestHandCanvas(props: QuestHandCanvasProps): JSXElement {
  const [hasFailed, setFailed] = createSignal(false);
  // stays true once opened, so collapsing pauses instead of unmounting
  const wasActivated = createMemo<boolean>(
    (previous) =>
      previous || (props.active && supportsWebgl2() && !prefersReducedMotion()),
    false,
  );
  const fail = (error: unknown): void => {
    console.debug("3D hands unavailable, showing the fallback", error);
    setFailed(true);
  };

  return (
    <Show when={wasActivated() && !hasFailed()} fallback={props.fallback}>
      <ErrorBoundary
        fallback={(error) => {
          console.debug("3D hands failed to load", error);
          return props.fallback;
        }}
      >
        <Suspense fallback={props.fallback}>
          <Inner {...props} onError={fail} />
        </Suspense>
      </ErrorBoundary>
    </Show>
  );
}
