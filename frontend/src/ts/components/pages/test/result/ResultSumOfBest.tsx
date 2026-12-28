import { computeSumOfBest } from "@monkeytype/analysis";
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
};

const MAX_LOGS_FOR_SPLITS = 500;
const FULL_COVERAGE_RATIO = 0.95;

/**
 * Quiet, theme-matched single line showing Speedrun Sum of Best WPM and subtle
 * word coverage when below 95%. Never blocks or delays Tab and never steals focus.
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
      // Include both completed and aborted "free" logs so clean completed words
      // from aborted runs contribute to Sum of Best coverage.
      const { logs } = await analysisStorage.listLogs({
        offset: 0,
        limit: MAX_LOGS_FOR_SPLITS,
      });
      if (logs.length === 0) return null;

      let wordList = providedWordList;
      if (wordList === undefined) {
        try {
          const loaded = await getLanguage(language);
          wordList = loaded.words;
        } catch {
          wordList = undefined;
        }
      }

      const sob = computeSumOfBest(logs, wordList);
      if (sob.sumOfBestWpm === null) return null;

      return {
        sumOfBestWpm: Math.round(sob.sumOfBestWpm),
        measuredWordCount: sob.measuredWordCount,
        totalWordCount: sob.totalWordCount,
      };
    },
  );

  const showCoverage = (data: SumOfBestView): boolean =>
    data.totalWordCount > 0 &&
    data.measuredWordCount < data.totalWordCount &&
    data.measuredWordCount / data.totalWordCount < FULL_COVERAGE_RATIO;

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
          <Show when={showCoverage(data())}>
            <span>
              {" "}
              ({data().measuredWordCount}/{data().totalWordCount} words)
            </span>
          </Show>
        </div>
      )}
    </Show>
  );
}
