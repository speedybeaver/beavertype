import { align } from "./align";
import { median, percentile, round1 } from "./math";
import type { RawLogV1_1 } from "./types";

export const MIN_CLEAN_SPLITS = 5;
export const SPLIT_WINDOW_SIZE = 20;
export const SPLIT_BEST_PERCENTILE = 0.2;
export const MAX_CLEAN_SPLIT_MS = 3_000;
export const MIN_COSTLIEST_WORD_GAP_MS = 10;

const MS_PER_CHAR_TO_WPM = 12_000;

export type CleanWordSplit = {
  word: string;
  wordIndex: number;
  /** Time from previous space keydown to this word's space keydown (ms). */
  splitMs: number;
};

export type WordSplitStats = {
  word: string;
  /** 20th percentile of the last 20 clean splits for this word (ms). */
  bestSplitMs: number;
  /** Number of clean splits retained in the rolling window (<= 20). */
  sampleCount: number;
  /** Most recent clean splits (oldest -> newest, <= 20). */
  recentSplitsMs: number[];
};

export type SumOfBestResult = {
  /** Sum of best WPM over the goal word list (or observed words), or null if insufficient data. */
  sumOfBestWpm: number | null;
  /** Words in the goal/observed set with >= MIN_CLEAN_SPLITS clean splits. */
  measuredWordCount: number;
  /** Total unique words in the goal word list (or observed clean words when no list passed). */
  totalWordCount: number;
  /** User's median ms per character+space across clean splits, used as fallback. */
  medianMsPerChar: number | null;
  /** Per-word split stats for all words meeting MIN_CLEAN_SPLITS. */
  wordSplits: Map<string, WordSplitStats>;
};

export type CostliestWordResult = {
  word: string;
  /** Positive gap (runSplitMs - bestSplitMs) in ms. */
  costMs: number;
  runSplitMs: number;
  bestSplitMs: number;
};

/**
 * Extracts clean, error-free word splits from a completed "free" log.
 * Only words after word 0 with both a preceding clean space and trailing clean
 * space are included. Words with errors, backspaces, deletions, or split times
 * exceeding 3000 ms are skipped.
 */
export function extractCleanWordSplits(log: RawLogV1_1): CleanWordSplit[] {
  if (log.aborted || log.settings.source !== "free") {
    return [];
  }

  const aligned = align(log);
  const targetWords = log.target.split(" ");
  if (targetWords.length < 2) {
    return [];
  }

  const dirtyWords = new Set<number>();
  const spaceTimeByWord = new Map<number, number>();

  for (const ks of aligned.trace) {
    if (ks.wordIndex === null) continue;
    const wi = ks.wordIndex;

    if (
      ks.error !== null ||
      ks.kind === "backspace" ||
      ks.kind === "word_delete" ||
      ks.wasDeleted
    ) {
      dirtyWords.add(wi);
      continue;
    }

    if (
      ks.kind === "char" &&
      ks.expected === " " &&
      ks.key === " " &&
      !spaceTimeByWord.has(wi)
    ) {
      spaceTimeByWord.set(wi, ks.t);
    }
  }

  const splits: CleanWordSplit[] = [];
  for (let wi = 1; wi < targetWords.length; wi += 1) {
    const word = targetWords[wi];
    if (word === undefined || word.length === 0) continue;
    if (dirtyWords.has(wi)) continue;

    const prevSpaceT = spaceTimeByWord.get(wi - 1);
    const currSpaceT = spaceTimeByWord.get(wi);
    if (prevSpaceT === undefined || currSpaceT === undefined) continue;

    const splitMs = currSpaceT - prevSpaceT;
    if (splitMs <= 0 || splitMs > MAX_CLEAN_SPLIT_MS) continue;

    splits.push({ word, wordIndex: wi, splitMs });
  }

  return splits;
}

/**
 * Computes Speedrun "Sum of Best" WPM and per-word best split stats from a
 * collection of logs. Only completed "free" logs are used.
 *
 * Each word's bestSplitMs is the 20th percentile of its last 20 clean splits
 * (requiring >= MIN_CLEAN_SPLITS = 5). Words below that threshold fall back to
 * the user's median ms/char * (word.length + 1).
 */
export function computeSumOfBest(
  logs: readonly RawLogV1_1[],
  wordList?: readonly string[],
): SumOfBestResult {
  const eligible = logs
    .filter((log) => !log.aborted && log.settings.source === "free")
    .sort((a, b) => a.startedAt - b.startedAt);

  const historyByWord = new Map<string, number[]>();
  const allMsPerChar: number[] = [];

  for (const log of eligible) {
    for (const split of extractCleanWordSplits(log)) {
      let arr = historyByWord.get(split.word);
      if (arr === undefined) {
        arr = [];
        historyByWord.set(split.word, arr);
      }
      arr.push(split.splitMs);
      if (arr.length > SPLIT_WINDOW_SIZE) {
        arr.shift();
      }
      allMsPerChar.push(split.splitMs / (split.word.length + 1));
    }
  }

  const wordSplits = new Map<string, WordSplitStats>();
  for (const [word, recent] of historyByWord) {
    if (recent.length < MIN_CLEAN_SPLITS) continue;
    const p20 = percentile(recent, SPLIT_BEST_PERCENTILE);
    if (p20 === null || p20 <= 0) continue;
    wordSplits.set(word, {
      word,
      bestSplitMs: p20,
      sampleCount: recent.length,
      recentSplitsMs: recent,
    });
  }

  const medianMsPerChar = median(allMsPerChar);

  const targetSet =
    wordList !== undefined && wordList.length > 0
      ? Array.from(new Set(wordList.filter((w) => w.length > 0)))
      : Array.from(historyByWord.keys());

  const totalWordCount = targetSet.length;
  let measuredWordCount = 0;
  let totalBestMs = 0;
  let totalChars = 0;

  for (const word of targetSet) {
    const charLen = word.length + 1;
    const measured = wordSplits.get(word);
    if (measured !== undefined) {
      measuredWordCount += 1;
      totalBestMs += measured.bestSplitMs;
      totalChars += charLen;
    } else if (medianMsPerChar !== null && medianMsPerChar > 0) {
      totalBestMs += medianMsPerChar * charLen;
      totalChars += charLen;
    }
  }

  const sumOfBestWpm =
    measuredWordCount > 0 && totalBestMs > 0 && totalChars > 0
      ? round1(MS_PER_CHAR_TO_WPM / (totalBestMs / totalChars))
      : null;

  return {
    sumOfBestWpm,
    measuredWordCount,
    totalWordCount,
    medianMsPerChar,
    wordSplits,
  };
}

/**
 * Returns the single clean word in `log` with the largest positive gap above
 * its personal `bestSplitMs`, or null if no word exceeds 10 ms.
 */
export function findCostliestWordInRun(
  log: RawLogV1_1,
  wordSplits: ReadonlyMap<string, WordSplitStats>,
): CostliestWordResult | null {
  if (log.aborted || log.settings.source !== "free" || wordSplits.size === 0) {
    return null;
  }

  let worst: CostliestWordResult | null = null;
  let worstGap = -Infinity;
  for (const split of extractCleanWordSplits(log)) {
    const stats = wordSplits.get(split.word);
    if (stats === undefined) continue;

    const gap = split.splitMs - stats.bestSplitMs;
    if (gap <= MIN_COSTLIEST_WORD_GAP_MS) continue;

    if (gap > worstGap) {
      worstGap = gap;
      worst = {
        word: split.word,
        costMs: round1(gap),
        runSplitMs: round1(split.splitMs),
        bestSplitMs: round1(stats.bestSplitMs),
      };
    }
  }

  return worst;
}
