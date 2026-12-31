import { createSignal, For, JSXElement, Show } from "solid-js";

import { cn } from "../../../utils/cn";
import {
  QuestHandCanvas,
  type QuestHandCanvasProps,
} from "../../hands/QuestHandCanvas";

type Clip = {
  id: string;
  title: string;
  note: string;
} & Pick<QuestHandCanvasProps, "didPresses" | "shouldPresses">;

const CLIPS: readonly Clip[] = [
  {
    id: "rest",
    title: "Home-row rest",
    note: "No presses: pads on ASDF / JKL; and both thumbs on space.",
    didPresses: [],
    shouldPresses: [],
  },
  {
    id: "should",
    title: "should: l → d swap",
    note: "You hit d before l. It should be l first, then d.",
    didPresses: [
      { code: "KeyU", t: 0, d: 80 },
      { code: "KeyD", t: 95, d: 85 },
      { code: "KeyL", t: 135, d: 80 },
    ],
    shouldPresses: [
      { code: "KeyU", t: 0, d: 80 },
      { code: "KeyL", t: 100, d: 80 },
      { code: "KeyD", t: 190, d: 85 },
    ],
  },
  {
    id: "develop",
    title: "develop: d → e",
    note: "You hop with one finger. It should roll: ring finger takes e while the middle finger still holds d.",
    didPresses: [
      { code: "KeyD", t: 0, d: 85, finger: "L3" },
      { code: "KeyE", t: 190, d: 80, finger: "L3" },
      { code: "KeyV", t: 300, d: 80, finger: "L2" },
    ],
    shouldPresses: [
      { code: "KeyD", t: 0, d: 110, finger: "L3" },
      { code: "KeyE", t: 80, d: 80, finger: "L4" },
      { code: "KeyV", t: 180, d: 80, finger: "L2" },
    ],
  },
  {
    id: "reach",
    title: "Every key",
    note: "Each finger walks its own keys, to catch poses that lock or bend wrong.",
    didPresses: [],
    shouldPresses: Array.from(
      "1qaz2wsx3edc4rfv5tgb 6yhn7ujm8ik,9ol.0p;/",
      (key, i) => ({ code: codeOf(key), t: i * 170, d: 90 }),
    ),
  },
];

function codeOf(key: string): string {
  if (key >= "0" && key <= "9") return `Digit${key}`;
  const punctuation: Record<string, string> = {
    " ": "Space",
    ",": "Comma",
    ".": "Period",
    ";": "Semicolon",
    "/": "Slash",
  };
  return punctuation[key] ?? `Key${key.toUpperCase()}`;
}

function Knob(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onInput: (value: number) => void;
}): JSXElement {
  return (
    <label class="flex flex-col gap-1 text-xs text-sub">
      <span>
        {props.label}{" "}
        <span class="font-mono text-text">
          {props.value.toFixed(props.step < 1 ? 2 : 0)}
        </span>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onInput={(e) => props.onInput(Number(e.currentTarget.value))}
      />
    </label>
  );
}

/** `/dev/hands`: eyeballs the 3D hand poses with sample clips and live knobs. */
export function HandsHarnessPage(): JSXElement {
  const [clip, setClip] = createSignal<Clip>(CLIPS[0] as Clip);
  const [active, setActive] = createSignal(true);
  const [mode, setMode] = createSignal<"did_vs_should" | "should_only">(
    "did_vs_should",
  );
  const [cameraPitch, setCameraPitch] = createSignal(68);
  const [wristMm, setWristMm] = createSignal(26);
  const [speed, setSpeed] = createSignal(0.3);

  const chip = (selected: boolean): string =>
    cn(
      "cursor-pointer rounded px-3 py-1.5 text-xs transition-colors",
      selected ? "bg-main text-bg" : "bg-sub-alt text-sub hover:text-text",
    );

  return (
    <div class="content flex min-w-0 flex-col gap-4 py-2">
      <h1 class="text-2xl font-semibold text-text">Hands calibration</h1>
      <div class="flex flex-wrap gap-2">
        <For each={CLIPS}>
          {(item) => (
            <button
              type="button"
              class={chip(clip().id === item.id)}
              onClick={() => setClip(item)}
            >
              {item.title}
            </button>
          )}
        </For>
      </div>

      <div class="rounded bg-sub-alt/40">
        <QuestHandCanvas
          didPresses={clip().didPresses}
          shouldPresses={clip().shouldPresses}
          fingerModel={null}
          active={active()}
          mode={mode()}
          tuning={{
            cameraPitch: cameraPitch(),
            wristHeight: wristMm() / 1000,
            speed: speed(),
          }}
          fallback={
            <p class="p-6 text-center text-xs text-sub">
              Loading 3D hands. If this stays, WebGL2 is missing or reduced
              motion is on.
            </p>
          }
        />
      </div>
      <p class="text-xs text-sub">{clip().note}</p>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Knob
          label="Camera pitch (°)"
          value={cameraPitch()}
          min={25}
          max={90}
          step={1}
          onInput={setCameraPitch}
        />
        <Knob
          label="Wrist height (mm)"
          value={wristMm()}
          min={10}
          max={60}
          step={1}
          onInput={setWristMm}
        />
        <Knob
          label="Playback speed (x)"
          value={speed()}
          min={0.05}
          max={1}
          step={0.05}
          onInput={setSpeed}
        />
      </div>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          class={chip(active())}
          onClick={() => setActive((on) => !on)}
        >
          {active() ? "Playing" : "Paused"}
        </button>
        <Show when={clip().didPresses.length > 0}>
          <button
            type="button"
            class={chip(mode() === "did_vs_should")}
            onClick={() =>
              setMode((m) =>
                m === "did_vs_should" ? "should_only" : "did_vs_should",
              )
            }
          >
            Show what you did
          </button>
        </Show>
      </div>
    </div>
  );
}
