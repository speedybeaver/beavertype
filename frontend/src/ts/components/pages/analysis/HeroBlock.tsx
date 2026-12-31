import type { SkillTrackEntry, SumOfBestResult } from "@monkeytype/analysis";

import { computeHonestSpeedBanked } from "@monkeytype/analysis";
import { createMemo, For, JSXElement, Show } from "solid-js";

import { dayToMs, masteredOn, type SpeedDay, type TestSpeed } from "./skillMap";

const formatWpm = (wpm: number | null): string =>
  wpm === null ? "—" : String(Math.round(wpm));

export function formatDay(day: string): string {
  return new Date(dayToMs(day)).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function Metric(props: {
  id: string;
  label: string;
  value: string;
  unit: string;
  note: string;
}): JSXElement {
  return (
    <div data-ui-element={props.id} class="flex flex-col gap-1">
      <span class="text-xs text-sub">{props.label}</span>
      <span class="text-text">
        <span class="text-4xl font-semibold">{props.value}</span>{" "}
        <span class="text-sm text-sub">{props.unit}</span>
      </span>
      <span class="text-xs text-sub">{props.note}</span>
    </div>
  );
}

const WIDTH = 600;
const HEIGHT = 96;
const PAD_X = 10;
const PAD_Y = 14;

type Point = SpeedDay & { x: number; y: number };

/** Daily median speed, with a dot on each day a skill was mastered. */
function SpeedTrend(props: {
  days: readonly SpeedDay[];
  skills: readonly SkillTrackEntry[];
}): JSXElement {
  const points = createMemo<Point[]>(() => {
    const days = props.days;
    const first = days[0];
    const last = days[days.length - 1];
    if (first === undefined || last === undefined) return [];
    const start = dayToMs(first.day);
    const span = Math.max(1, dayToMs(last.day) - start);
    const speeds = days.map((d) => d.wpm);
    const low = Math.min(...speeds);
    const range = Math.max(5, Math.max(...speeds) - low);
    return days.map((d) => ({
      ...d,
      x: PAD_X + ((dayToMs(d.day) - start) / span) * (WIDTH - 2 * PAD_X),
      y: HEIGHT - PAD_Y - ((d.wpm - low) / range) * (HEIGHT - 2 * PAD_Y),
    }));
  });

  const mastered = createMemo<{ point: Point; features: string[] }[]>(() => {
    const byPoint = new Map<Point, string[]>();
    for (const skill of props.skills) {
      const day = masteredOn(skill);
      if (day === null) continue;
      // cold checks can fall on a day without tests: use the last one before
      const point =
        points().findLast((p) => p.day <= day) ?? points()[0] ?? null;
      if (point === null) continue;
      byPoint.set(point, [...(byPoint.get(point) ?? []), skill.feature]);
    }
    return [...byPoint].map(([point, features]) => ({ point, features }));
  });

  return (
    <Show
      when={points().length > 1}
      fallback={
        <p class="text-xs text-sub">
          Your speed trend appears here after tests on two different days.
        </p>
      }
    >
      <figure class="flex flex-col gap-1">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          role="img"
          aria-label={`Median test speed per day, from ${formatWpm(points()[0]?.wpm ?? null)} to ${formatWpm(points().at(-1)?.wpm ?? null)} WPM`}
          class="h-auto w-full"
          data-ui-element="speedTrend"
        >
          <polyline
            points={points()
              .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
              .join(" ")}
            fill="none"
            stroke="var(--sub-color)"
            style={{
              "stroke-width": "2",
              "stroke-linejoin": "round",
              "stroke-linecap": "round",
            }}
          ></polyline>
          <For each={mastered()}>
            {({ point }) => (
              <circle
                data-ui-element="masteryDot"
                cx={point.x}
                cy={point.y}
                r="5"
                fill="var(--main-color)"
                stroke="var(--sub-alt-color)"
                style={{ "stroke-width": "2" }}
              ></circle>
            )}
          </For>
          <For each={points()}>
            {(point) => (
              <circle
                cx={point.x}
                cy={point.y}
                r="10"
                fill="transparent"
                class="hover:fill-text/20"
              >
                <title>
                  {[
                    `${formatDay(point.day)}: ${formatWpm(point.wpm)} WPM median, ${point.runs} ${point.runs === 1 ? "test" : "tests"}`,
                    ...mastered()
                      .filter((m) => m.point === point)
                      .map((m) => `Mastered ${m.features.join(", ")}`),
                  ].join("\n")}
                </title>
              </circle>
            )}
          </For>
        </svg>
        <figcaption class="flex justify-between text-xs text-sub">
          <span>{formatDay(points()[0]?.day ?? "")}</span>
          <Show when={mastered().length > 0}>
            <span>
              <span class="text-main">●</span> skill mastered
            </span>
          </Show>
          <span>{formatDay(points().at(-1)?.day ?? "")}</span>
        </figcaption>
      </figure>
    </Show>
  );
}

export function HeroBlock(props: {
  speed: TestSpeed;
  sumOfBest: SumOfBestResult | null;
  skills: readonly SkillTrackEntry[];
}): JSXElement {
  const masteredCount = (): number =>
    props.skills.filter((s) => s.stage === "mastered").length;

  return (
    <section
      data-ui-element="skillMapHero"
      class="flex flex-col gap-5 rounded bg-sub-alt p-5"
    >
      <div class="grid grid-cols-1 gap-5 sm:grid-cols-3">
        <Metric
          id="heroTestSpeed"
          label="Test speed"
          value={formatWpm(props.speed.median)}
          unit={`/ ${formatWpm(props.speed.p90)} WPM`}
          note={
            props.speed.runs > 0
              ? `median / best 10% of ${props.speed.runs} ${props.speed.runs === 1 ? "test" : "tests"}`
              : "Finish a test to see your speed"
          }
        />
        <Metric
          id="heroSumOfBest"
          label="Sum of best"
          value={formatWpm(props.sumOfBest?.sumOfBestWpm ?? null)}
          unit="WPM"
          note={
            props.sumOfBest !== null && props.sumOfBest.sumOfBestWpm !== null
              ? `your best recent split of each word (${props.sumOfBest.measuredWordCount}/${props.sumOfBest.totalWordCount} measured)`
              : "Needs 20 clean splits of a word"
          }
        />
        <Metric
          id="heroSpeedBanked"
          label="Speed banked"
          value={computeHonestSpeedBanked(props.skills).toFixed(1)}
          unit="WPM"
          note={
            masteredCount() > 0
              ? `from ${masteredCount()} mastered ${masteredCount() === 1 ? "skill" : "skills"}`
              : "Counts once a skill holds on 2 cold days"
          }
        />
      </div>
      <SpeedTrend days={props.speed.days} skills={props.skills} />
    </section>
  );
}
