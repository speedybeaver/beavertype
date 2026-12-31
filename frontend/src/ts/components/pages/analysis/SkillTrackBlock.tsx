import {
  PROMOTE_MIN_DAYS,
  SPACE_TOKEN,
  type SkillTrackEntry,
} from "@monkeytype/analysis";
import { createMemo, For, JSXElement, ParentProps, Show } from "solid-js";

import type { UpNextSkill } from "./skillMap";

import { cn } from "../../../utils/cn";
import { Button } from "../../common/Button";
import { Fa, type FaProps } from "../../common/Fa";
import { formatDay } from "./HeroBlock";

type Tone = "gold" | "amber" | "muted" | "plain";

function SkillGroup(
  props: ParentProps<{ id: string; title: string; fa: FaProps }>,
): JSXElement {
  return (
    <div data-ui-element={props.id} class="flex flex-col gap-2">
      <h3 class="flex items-center gap-1.5 text-xs text-sub">
        <Fa {...props.fa} fixedWidth />
        {props.title}
      </h3>
      <div class="flex flex-wrap gap-2">{props.children}</div>
    </div>
  );
}

function SkillChip(
  props: ParentProps<{ feature: string; tone: Tone }>,
): JSXElement {
  return (
    <span
      data-skill={props.feature}
      class={cn(
        "inline-flex items-center gap-2 rounded border border-transparent px-2.5 py-1.5 text-xs",
        {
          "bg-main text-bg": props.tone === "gold",
          "border-main/50 bg-main/10 text-text": props.tone === "amber",
          "border-error/40 bg-error/10 text-text": props.tone === "muted",
          "bg-bg text-text": props.tone === "plain",
        },
      )}
    >
      <span class="font-mono text-sm font-semibold">{props.feature}</span>
      {props.children}
    </span>
  );
}

function lastColdDay(skill: SkillTrackEntry): string | null {
  return skill.coldChecks.at(-1)?.day ?? null;
}

const CAUSE_LABEL: Readonly<Record<UpNextSkill["cause"], string>> = {
  order_error: "keys land in the wrong order",
  mechanical: "one finger has to hop",
  planning: "you hesitate here",
  boundary: "slow around the space bar",
};

export type SkillTrackBlockProps = {
  skills: readonly SkillTrackEntry[];
  upNext: readonly UpNextSkill[];
  /** False with no goal selected: there is nothing to train towards. */
  canTrain: boolean;
  onTrain: (feature: string) => void;
};

export function SkillTrackBlock(props: SkillTrackBlockProps): JSXElement {
  const inStage = (...stages: SkillTrackEntry["stage"][]): SkillTrackEntry[] =>
    props.skills.filter((s) => stages.includes(s.stage));
  const mastered = createMemo(() =>
    inStage("mastered").sort((a, b) => b.netWpmDelta - a.netWpmDelta),
  );
  const consolidating = createMemo(() => inStage("consolidating"));
  const slipping = createMemo(() => inStage("slipping"));
  const training = createMemo(() => inStage("queued", "clean_lock", "blend"));

  return (
    <section
      data-ui-element="skillTrack"
      class="flex flex-col gap-5 rounded bg-sub-alt p-5"
    >
      <h2 class="text-base font-semibold text-text">Skill track</h2>

      <SkillGroup
        id="skillsMastered"
        title="Mastered"
        fa={{ icon: "fa-trophy" }}
      >
        <For
          each={mastered()}
          fallback={
            <span class="text-xs text-sub">
              Nothing yet. A skill counts once it holds on {PROMOTE_MIN_DAYS}{" "}
              separate days without warming up.
            </span>
          }
        >
          {(skill) => (
            <SkillChip feature={skill.feature} tone="gold">
              <span class="font-mono">+{skill.netWpmDelta.toFixed(1)} WPM</span>
              <Show when={lastColdDay(skill)}>
                {(day) => <span>held {formatDay(day())}</span>}
              </Show>
            </SkillChip>
          )}
        </For>
      </SkillGroup>

      <Show when={consolidating().length > 0}>
        <SkillGroup
          id="skillsConsolidating"
          title="Consolidating"
          fa={{ icon: "fa-hourglass-half" }}
        >
          <For each={consolidating()}>
            {(skill) => (
              <SkillChip feature={skill.feature} tone="amber">
                <span class="text-sub">
                  {Math.min(
                    skill.coldChecks.filter((c) => c.passed).length,
                    PROMOTE_MIN_DAYS,
                  )}
                  /{PROMOTE_MIN_DAYS} cold days
                </span>
              </SkillChip>
            )}
          </For>
        </SkillGroup>
      </Show>

      <Show when={slipping().length > 0}>
        <SkillGroup
          id="skillsSlipping"
          title="Slipping, due a refresher"
          fa={{ icon: "fa-exclamation-triangle" }}
        >
          <For each={slipping()}>
            {(skill) => (
              <SkillChip feature={skill.feature} tone="muted">
                <Show when={props.canTrain}>
                  <button
                    type="button"
                    class="cursor-pointer text-sub hover:text-text"
                    aria-label={`Refresh ${skill.feature}`}
                    onClick={() => props.onTrain(skill.feature)}
                  >
                    refresh
                  </button>
                </Show>
              </SkillChip>
            )}
          </For>
        </SkillGroup>
      </Show>

      <Show when={training().length > 0}>
        <SkillGroup
          id="skillsTraining"
          title="In training"
          fa={{ icon: "fa-bullseye" }}
        >
          <For each={training()}>
            {(skill) => (
              <SkillChip feature={skill.feature} tone="plain">
                <Show when={props.canTrain}>
                  <button
                    type="button"
                    class="cursor-pointer text-sub hover:text-text"
                    aria-label={`Continue ${skill.feature}`}
                    onClick={() => props.onTrain(skill.feature)}
                  >
                    continue
                  </button>
                </Show>
              </SkillChip>
            )}
          </For>
        </SkillGroup>
      </Show>

      <div data-ui-element="skillsUpNext" class="flex flex-col gap-2">
        <h3 class="text-xs text-sub">Top 3 up next</h3>
        <Show
          when={props.canTrain}
          fallback={
            <p class="text-xs text-sub">Pick a goal above to train for it.</p>
          }
        >
          <ol class="flex flex-col gap-2">
            <For
              each={props.upNext}
              fallback={
                <li class="text-xs text-sub">
                  Not enough data yet. Keep typing: a letter pair needs about 25
                  clean reps before it can be trained.
                </li>
              }
            >
              {(skill) => (
                <li class="flex flex-wrap items-center gap-x-4 gap-y-1 rounded bg-bg px-3 py-2 text-xs">
                  <span class="min-w-[4ch] font-mono text-lg font-semibold text-text">
                    {skill.feature}
                  </span>
                  <span class="text-text">
                    up to +{skill.wpmGain.toFixed(1)} WPM
                  </span>
                  <span class="text-sub">
                    ~{Math.max(1, Math.round(skill.minutes))} min
                  </span>
                  <span class="grow text-sub">{CAUSE_LABEL[skill.cause]}</span>
                  <Button
                    variant="button"
                    class="px-3 py-1.5 text-xs"
                    text="Train this"
                    onClick={() => props.onTrain(skill.feature)}
                  />
                </li>
              )}
            </For>
          </ol>
        </Show>
        <Show when={props.upNext.some((s) => s.feature.includes(SPACE_TOKEN))}>
          <p class="text-xs text-sub">{SPACE_TOKEN} is the space bar.</p>
        </Show>
      </div>
    </section>
  );
}
