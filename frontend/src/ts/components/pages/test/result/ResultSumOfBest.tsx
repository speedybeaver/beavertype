import {
  computeSumOfBest,
  findCostliestWordInRun,
  type CostliestWordResult,
} from "@monkeytype/analysis";
import { Language } from "@monkeytype/schemas/languages";
import { createResource, JSXElement, Show } from "solid-js";

import {
  analysisStorage,
  getAnalysisStorageRevision,
} from "../../../../analysis/storage";
import { getIsScreenshotting } from "../../../../states/core";
import { CompletedResult } from "../../../../states/test";
import { getLanguage } from "../../../../utils/json-data";

export type ResultSumOfBestProps = {
  result: CompletedResult;
  wordList?: readonly string[];
};

type SumOfBestView = {
  sumOfBestWpm: number;
  measuredWordCount: number;
  totalWordCount: number;
  costliest: CostliestWordResult | null;
};

const MAX_LOGS_FOR_SPLITS = 200;

/**
 * Quiet, theme-matched single line showing Speedrun Sum of Best WPM and the
 * single costliest clean word in the just-finished run. Never blocks or delays
 * Tab and never steals focus.
 */
export function ResultSumOfBest(props: ResultSumOfBestProps): JSXElement {
  const [summary] = createResource<
    SumOfBestView | null,
    {
      rev: number;
      language: Language;
      timestamp: number;
      wordList: readonly string[] | undefined;
    }
  >(
    () => ({
      rev: getAnalysisStorageRevision(),
      language: props.result.language,
      timestamp: props.result.timestamp,
      wordList: props.wordList,
    }),
    async ({ language, wordList: providedWordList }) => {
      const { logs } = await analysisStorage.listLogs({
        filter: "completed",
        offset: 0,
        limit: MAX_LOGS_FOR_SPLITS,
      });
      if (logs.length === 0) return null;

      let wordList = providedWordList;
      if (wordList === undefined && language !== "") {
        try {
          const loaded = await getLanguage(language);
          wordList = loaded.words;
        } catch {
          wordList = undefined;
        }
      }

      const sob = computeSumOfBest(logs, wordList);
      if (sob.sumOfBestWpm === null) return null;

      const latestFreeLog =
        logs.find((log) => !log.aborted && log.settings.source === "free") ??
        null;
      const costliest =
        latestFreeLog !== null
          ? findCostliestWordInRun(latestFreeLog, sob.wordSplits)
          : null;

      return {
        sumOfBestWpm: Math.round(sob.sumOfBestWpm),
        measuredWordCount: sob.measuredWordCount,
        totalWordCount: sob.totalWordCount,
        costliest,
      };
    },
  );

  return (
    <Show when={!getIsScreenshotting() ? summary() : null}>
      {(data) => (
        <div
          data-ui-element="resultSumOfBest"
          class="mb-4 text-center font-mono text-xs text-sub"
        >
          <span>
            sum of best <span class="text-main">{data().sumOfBestWpm} wpm</span>
          </span>
          <Show when={data().costliest}>
            {(cost) => (
              <span>
                {" "}
                &middot; <span class="text-main">{cost().word}</span> +
                {Math.round(cost().costMs)} ms
              </span>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}
