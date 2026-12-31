import type {
  FingerAssignmentSource,
  FingerClique,
  FingerId,
  KeyFingerEstimate,
  PersonalFingerModel,
} from "@monkeytype/analysis";

import { createMemo, createSignal, For, JSXElement, Show } from "solid-js";

import { updateTrainingState } from "../../../analysis/trainingState";
import { cn } from "../../../utils/cn";
import { AnsiKeyboardSvg, formatKeycapLabel } from "./AnsiKeyboardSvg";

const FINGERS: readonly FingerId[] = [
  "L5",
  "L4",
  "L3",
  "L2",
  "L1",
  "R1",
  "R2",
  "R3",
  "R4",
  "R5",
];
const DIGIT_NAMES = ["thumb", "index", "middle", "ring", "pinky"];

export function fingerName(finger: FingerId): string {
  const hand = finger.startsWith("L") ? "left" : "right";
  return `${hand} ${DIGIT_NAMES[Number(finger[1]) - 1]}`;
}

/** Colours go by finger, the same for both hands. */
const digitGroup = (finger: FingerId): string => `digit${finger[1]}`;
const DIGIT_GROUPS: readonly FingerClique[] = [2, 3, 4, 5, 1].map((digit) => ({
  id: `digit${digit}`,
  codes: [],
  meanFlightMs: 0,
  confidence: "high",
}));

const SOURCE_LABEL: Readonly<Record<FingerAssignmentSource, string>> = {
  factor_graph: "read from your timing",
  user_fixed: "set by you",
  video_scan: "from your hand scan",
  prior: "textbook guess",
};

function pinFinger(code: string, finger: FingerId | null): void {
  updateTrainingState((state) => {
    const { [code]: _, ...rest } = state.fingerOverrides;
    return {
      ...state,
      fingerOverrides: finger === null ? rest : { ...rest, [code]: finger },
    };
  });
}

export type HandMapBlockProps = {
  model: PersonalFingerModel;
  keyLabels: Readonly<Record<string, string>>;
};

export function HandMapBlock(props: HandMapBlockProps): JSXElement {
  const [selected, setSelected] = createSignal<string | null>(null);
  const [hovered, setHovered] = createSignal<string | null>(null);
  const shown = (): string | null => hovered() ?? selected();
  const label = (code: string): string =>
    formatKeycapLabel(code, props.keyLabels);

  const badges = createMemo<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(props.model.keys).map(([code, { finger }]) => [
        code,
        finger,
      ]),
    ),
  );
  // guesses stay plain, so a highlight means "measured, or set by you"
  const groups = createMemo<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(props.model.keys)
        .filter(([, { source }]) => source !== "prior")
        .map(([code, { finger }]) => [code, digitGroup(finger)]),
    ),
  );
  const contexts = createMemo(() =>
    Object.entries(props.model.contextOverrides).flatMap(
      ([pair, { toFinger }]) => {
        const [from, to] = pair.split("->");
        return from === undefined || to === undefined
          ? []
          : [{ from, to, toFinger }];
      },
    ),
  );

  return (
    <section
      data-ui-element="handMap"
      class="flex flex-col gap-4 rounded bg-sub-alt p-5"
    >
      <div class="flex flex-col gap-1">
        <h2 class="text-base font-semibold text-text">Hand map</h2>
        <p class="text-xs text-sub">
          Which finger you use for each key. Highlighted keys are measured or
          set by you, the rest are textbook guesses. Click a key to correct it.
        </p>
      </div>

      <AnsiKeyboardSvg
        keyLabels={props.keyLabels}
        keyToClique={groups()}
        cliques={DIGIT_GROUPS}
        badges={badges()}
        selectedKey={selected()}
        onSelectKey={setSelected}
        onHoverKey={setHovered}
        ariaLabel="Hand map: your finger for each key"
      />

      <div class="flex min-h-22 flex-col gap-2 text-xs">
        <Show
          when={shown()}
          fallback={<p class="text-sub">Hover or click a key.</p>}
        >
          {(code) => {
            const estimate = (): KeyFingerEstimate | undefined =>
              props.model.keys[code()];
            return (
              <p data-ui-element="handMapKey" class="text-sub">
                <span class="font-mono text-lg font-semibold text-text">
                  {label(code())}
                </span>{" "}
                <Show when={estimate()} fallback="No finger known yet">
                  {(e) => (
                    <>
                      <span class="text-text">
                        {e().finger} {fingerName(e().finger)}
                      </span>
                      {" · "}
                      {Math.round(e().confidence * 100)}% sure ·{" "}
                      {SOURCE_LABEL[e().source]}
                    </>
                  )}
                </Show>
              </p>
            );
          }}
        </Show>
        <Show when={selected()}>
          {(code) => (
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-sub">
                Wrong finger for {label(code())}? Tap to fix:
              </span>
              <For each={FINGERS}>
                {(finger) => {
                  const isCurrent = (): boolean =>
                    props.model.keys[code()]?.finger === finger;
                  return (
                    <button
                      type="button"
                      title={fingerName(finger)}
                      aria-label={`Use ${fingerName(finger)} for ${label(code())}`}
                      aria-pressed={isCurrent()}
                      class={cn(
                        "cursor-pointer rounded bg-bg px-2 py-1 font-mono text-sub transition-colors hover:text-text",
                        { "bg-main text-bg hover:text-bg": isCurrent() },
                      )}
                      onClick={() => pinFinger(code(), finger)}
                    >
                      {finger}
                    </button>
                  );
                }}
              </For>
              <Show when={props.model.keys[code()]?.source === "user_fixed"}>
                <button
                  type="button"
                  class="cursor-pointer px-2 py-1 text-sub underline hover:text-text"
                  onClick={() => pinFinger(code(), null)}
                >
                  undo my fix
                </button>
              </Show>
            </div>
          )}
        </Show>
      </div>

      <div class="flex flex-wrap gap-x-6 gap-y-1 text-xs text-sub">
        <Show when={props.model.doubleLetterFloorMs}>
          {(floor) => (
            <span data-ui-element="doubleLetterFloor">
              Fastest one finger repeats a key (F₀):{" "}
              <span class="font-mono text-text">{Math.round(floor())} ms</span>{" "}
              up to down
            </span>
          )}
        </Show>
        <For each={contexts()}>
          {({ from, to, toFinger }) => (
            <span>
              After {label(from)} you hit {label(to)} with your{" "}
              <span class="text-text">{fingerName(toFinger)}</span>
            </span>
          )}
        </For>
      </div>
    </section>
  );
}
