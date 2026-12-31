import type { PersonalFingerModel } from "@monkeytype/analysis";

import {
  createEffect,
  createSignal,
  JSXElement,
  on,
  onCleanup,
  onMount,
} from "solid-js";
import { PerspectiveCamera, Scene, Vector3 } from "three";

import type { QuestHandCanvasProps } from "./QuestHandCanvas";

import { getTheme } from "../../theme/state";
import {
  buildTrack,
  byDigit,
  type Digit,
  DIGITS,
  type FingertipSample,
  type HandPress,
  type HandSide,
  type HandTrack,
  homePosition,
  KEY_UNIT,
  sampleFingertip,
  solveHand,
  TYPING_REST,
} from "./handIk";
import {
  createHandMaterial,
  createKeyboard,
  createThemeUniforms,
  readTheme,
} from "./handMaterials";
import { createDepthReset, type HandModel, loadHand } from "./handModel";
import {
  acquireRenderer,
  type HandView,
  pause,
  play,
  releaseRenderer,
  resizeView,
} from "./rendererPool";

const SIDES: readonly HandSide[] = ["L", "R"];
const DEFAULT_SPEED = 0.3;
const DEFAULT_CAMERA_PITCH = 68;
const LEAD_IN_MS = 250;
const LEAD_OUT_MS = 350;
const FOV = 26;
/** What the camera has to fit: the board plus the hands below it. */
const VIEW_CENTER = new Vector3(0, 0.01, 0.044);
const VIEW_HALF_WIDTH = 7.9 * KEY_UNIT;
const VIEW_HALF_DEPTH = 4.8 * KEY_UNIT;
/** The new theme's css lands a debounce after the theme signal. */
const THEME_CSS_DELAY_MS = 200;

type Clip = {
  should: HandTrack;
  did: HandTrack | null;
  start: number;
  duration: number;
};
type Tips = Record<HandSide, Record<Digit, FingertipSample>>;

function buildClip(input: {
  should: readonly HandPress[];
  /** Null leaves the ghost out. */
  did: readonly HandPress[] | null;
  model: PersonalFingerModel | null;
}): Clip {
  const { should, did, model } = input;
  const presses = [...should, ...(did ?? [])];
  const start = Math.min(...presses.map((p) => p.t)) - LEAD_IN_MS;
  const end = Math.max(...presses.map((p) => p.t + (p.d ?? 0))) + LEAD_OUT_MS;
  const isEmpty = presses.length === 0;
  return {
    should: buildTrack(should, model),
    did: did === null ? null : buildTrack(did, model),
    start: isEmpty ? 0 : start,
    duration: isEmpty ? 0 : end - start,
  };
}

function sampleTips(track: HandTrack, t: number): Tips {
  const hand = (side: HandSide): Record<Digit, FingertipSample> =>
    byDigit((digit) =>
      sampleFingertip(track[side][digit], homePosition(side, digit), t),
    );
  return { L: hand("L"), R: hand("R") };
}

function pressedKeys(tips: Tips): Map<string, number> {
  const pressed = new Map<string, number>();
  for (const side of SIDES) {
    for (const digit of DIGITS) {
      const { code, press } = tips[side][digit];
      if (code !== null && press > 0) {
        pressed.set(code, Math.max(press, pressed.get(code) ?? 0));
      }
    }
  }
  return pressed;
}

/**
 * The WebGL half of QuestHandCanvas. Loaded lazily: everything that imports
 * three stays behind this module.
 */
export default function QuestHandCanvasInner(
  props: QuestHandCanvasProps & { onError: (error: unknown) => void },
): JSXElement {
  let containerRef: HTMLDivElement | undefined;

  onMount(() => {
    const container = containerRef;
    if (container === undefined) return;

    const scene = new Scene();
    const camera = new PerspectiveCamera(FOV, 2, 0.05, 3);
    const theme = createThemeUniforms();
    readTheme(theme);
    const keyboard = createKeyboard(theme);
    keyboard.legends.position.y = 0.0004;
    keyboard.legends.renderOrder = 1;
    scene.add(keyboard.keys, keyboard.legends);

    const materials = {
      L: createHandMaterial(theme, "hands"),
      R: createHandMaterial(theme, "hands"),
    };
    const ghostMaterials = {
      L: createHandMaterial(theme, "ghost"),
      R: createHandMaterial(theme, "ghost"),
    };
    let hands: Record<HandSide, HandModel> | null = null;
    let ghosts: Record<HandSide, HandModel> | null = null;
    const [isReady, setReady] = createSignal(false);
    let isDisposed = false;

    const currentClip = (): Clip =>
      buildClip({
        should: props.shouldPresses,
        did:
          props.mode === "should_only" || props.didPresses.length === 0
            ? null
            : props.didPresses,
        model: props.fingerModel,
      });
    let clip = currentClip();
    /** Clip time, advanced only by drawn frames: pausing resumes in place. */
    let elapsed = 0;
    let lastNow: number | null = null;

    const drawHands = (t: number): void => {
      if (hands === null || ghosts === null) return;
      const rest = {
        ...TYPING_REST,
        y: props.tuning?.wristHeight ?? TYPING_REST.y,
      };
      const should = sampleTips(clip.should, t);
      const did = clip.did === null ? null : sampleTips(clip.did, t);

      for (const side of SIDES) {
        const pose = (tips: Tips, hand: HandModel): void => {
          const pads = tips[side];
          hand.apply(
            solveHand(
              hand.rig,
              byDigit((digit) => pads[digit].position),
              rest,
            ),
          );
        };
        pose(should, hands[side]);
        for (const digit of DIGITS) {
          materials[side].glow[digit] = should[side][digit].engaged;
        }

        // the ghost only appears where what you did parts from what you should
        const { glow, reveal } = ghostMaterials[side];
        reveal.fill(0);
        if (did !== null) {
          pose(did, ghosts[side]);
          for (const digit of DIGITS) {
            const mine = did[side][digit];
            const apart = mine.position.distanceTo(
              should[side][digit].position,
            );
            const differs = Math.min(1, apart / (0.4 * KEY_UNIT));
            glow[digit] = mine.engaged;
            reveal[digit] = differs * mine.engaged;
            reveal[0] = Math.max(reveal[0] ?? 0, 0.35 * differs * mine.engaged);
          }
        }
        ghosts[side].root.visible = reveal.some((r) => r > 0.01);
      }

      const right = pressedKeys(should);
      const mine = did === null ? right : pressedKeys(did);
      const states = new Map<string, [number, number]>();
      for (const [code, press] of right) states.set(code, [press, 0]);
      for (const [code, press] of mine) {
        const expected = right.get(code) ?? 0;
        if (press > expected) states.set(code, [expected, press]);
      }
      keyboard.setPressed(states);
    };

    const view: HandView = {
      container,
      frame: (renderer, now) => {
        // cap the step so a hidden tab doesn't jump the clip on return
        const step = lastNow === null ? 0 : Math.min(now - lastNow, 100);
        lastNow = now;
        const { duration, start } = clip;
        if (duration > 0) {
          elapsed += step * (props.tuning?.speed ?? DEFAULT_SPEED);
          elapsed %= duration;
        }
        drawHands(start + elapsed);
        renderer.render(scene, camera);
        // nothing moves without a clip: one frame of the rest pose is enough
        return duration > 0 || hands === null;
      },
      resize: (width, height) => {
        camera.aspect = width / height;
        const pitch =
          ((props.tuning?.cameraPitch ?? DEFAULT_CAMERA_PITCH) * Math.PI) / 180;
        const half = Math.tan((FOV * Math.PI) / 360);
        const distance = Math.max(
          VIEW_HALF_WIDTH / (half * camera.aspect),
          VIEW_HALF_DEPTH / half,
        );
        camera.position
          .set(0, Math.sin(pitch), Math.cos(pitch))
          .multiplyScalar(distance)
          .add(VIEW_CENTER);
        camera.lookAt(VIEW_CENTER);
        camera.updateProjectionMatrix();
      },
    };

    const setPlaying = (active: boolean): void => {
      lastNow = null;
      if (active) play(view);
      else pause(view);
    };

    const observer = new ResizeObserver(() => resizeView(view));
    let themeTimer: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => {
      isDisposed = true;
      observer.disconnect();
      clearTimeout(themeTimer);
      releaseRenderer(view);
      keyboard.dispose();
      for (const { color, depth } of [
        ...Object.values(materials),
        ...Object.values(ghostMaterials),
      ]) {
        color.dispose();
        depth.dispose();
      }
      for (const hand of [
        ...Object.values(hands ?? {}),
        ...Object.values(ghosts ?? {}),
      ]) {
        hand.dispose();
      }
    });

    try {
      acquireRenderer(view);
    } catch (e) {
      props.onError(e);
      return;
    }
    observer.observe(container);

    const load = async (): Promise<void> => {
      const [left, right, ghostLeft, ghostRight] = await Promise.all([
        loadHand("L", materials.L, 3),
        loadHand("R", materials.R, 3),
        loadHand("L", ghostMaterials.L, 5),
        loadHand("R", ghostMaterials.R, 5),
      ]);
      const all = [left, right, ghostLeft, ghostRight];
      if (isDisposed) {
        for (const hand of all) hand.dispose();
        return;
      }
      hands = { L: left, R: right };
      ghosts = { L: ghostLeft, R: ghostRight };
      scene.add(...all.map((hand) => hand.root), createDepthReset(5));
      setReady(true);
    };
    const start = async (): Promise<void> => {
      try {
        await load();
      } catch (e) {
        if (!isDisposed) props.onError(e);
      }
    };
    void start();

    createEffect(
      on(
        currentClip,
        (next) => {
          clip = next;
          elapsed = 0;
          setPlaying(props.active);
        },
        { defer: true },
      ),
    );
    // on(): drawing reads props too, and those reads must not re-run this
    createEffect(
      on(
        () => [props.active, isReady()] as const,
        ([active]) => setPlaying(active),
      ),
    );
    createEffect(
      on(
        () => [props.tuning?.cameraPitch, props.tuning?.wristHeight],
        () => resizeView(view),
        { defer: true },
      ),
    );
    createEffect(
      on(
        getTheme,
        () => {
          clearTimeout(themeTimer);
          themeTimer = setTimeout(() => {
            readTheme(theme);
            resizeView(view);
          }, THEME_CSS_DELAY_MS);
        },
        { defer: true },
      ),
    );
  });

  return (
    <div
      ref={(el) => (containerRef = el)}
      role="img"
      aria-label="3D hands over a keyboard, replaying which finger hits which key"
      class="relative aspect-2/1 w-full overflow-hidden"
    ></div>
  );
}
