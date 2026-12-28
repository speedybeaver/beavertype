import { describe, expect, it } from "vitest";
import {
  computeSumOfBest,
  extractCleanWordSplits,
  findCostliestWordInRun,
  MIN_CLEAN_SPLITS,
} from "../src/splits";
import type { KeyEventV1_1, LogSource, RawLogV1_1 } from "../src/types";
import { makeTestLog } from "./fixtures";

function buildLogWithWordSplits(
  words: string[],
  msPerCharByWord: Record<string, number>,
  options: {
    logId?: string;
    startedAt?: number;
    source?: LogSource;
    aborted?: boolean;
    errorWordIndex?: number;
    backspaceWordIndex?: number;
    defaultMsPerChar?: number;
  } = {},
): RawLogV1_1 {
  const defaultMpc = options.defaultMsPerChar ?? 50;
  const target = words.join(" ");
  const events: KeyEventV1_1[] = [];
  let t = 0;

  for (let wi = 0; wi < words.length; wi += 1) {
    const word = words[wi] ?? "";
    const mpc = msPerCharByWord[word] ?? defaultMpc;

    for (let ci = 0; ci < word.length; ci += 1) {
      const ch = word[ci] ?? "";
      if (wi === options.errorWordIndex && ci === 0) {
        events.push({
          t,
          d: 40,
          code: "KeyZ",
          key: ch === "z" ? "x" : "z",
        });
      } else if (wi === options.backspaceWordIndex && ci === 0) {
        events.push({ t, d: 40, code: "KeyZ", key: "z" });
        t += mpc;
        events.push({ t, d: 40, code: "Backspace", key: "Backspace" });
        t += mpc;
        events.push({
          t,
          d: 40,
          code: `Key${ch.toUpperCase()}`,
          key: ch,
        });
      } else {
        events.push({
          t,
          d: 40,
          code: `Key${ch.toUpperCase()}`,
          key: ch,
        });
      }
      t += mpc;
    }

    if (wi < words.length - 1) {
      events.push({ t, d: 40, code: "Space", key: " " });
      const nextWord = words[wi + 1] ?? "";
      t += msPerCharByWord[nextWord] ?? defaultMpc;
    }
  }

  return makeTestLog({
    logId: options.logId ?? "01JDM8Z6N3K8Q7M4W2P9V1X001",
    startedAt: options.startedAt ?? Date.UTC(2026, 11, 1),
    aborted: options.aborted ?? false,
    target,
    events,
    settings: {
      stopOnError: false,
      blindMode: false,
      lazyMode: false,
      emulatedLayout: null,
      source: options.source ?? "free",
    },
  });
}

describe("splits (Sum of Best)", () => {
  it("extracts clean splits after word 0 and skips errors, backspaces, pauses >3000ms, aborted, drill, and cold_check", () => {
    const cleanLog = buildLogWithWordSplits(["the", "quick", "brown", "fox"], {
      the: 50,
      quick: 60,
      brown: 70,
      fox: 50,
    });
    const splits = extractCleanWordSplits(cleanLog);
    // Only words after word 0 with both spaces: quick (6*60=360ms), brown (6*70=420ms)
    expect(splits).toEqual([
      { word: "quick", wordIndex: 1, splitMs: 360 },
      { word: "brown", wordIndex: 2, splitMs: 420 },
    ]);

    const errLog = buildLogWithWordSplits(
      ["the", "quick", "brown", "fox"],
      { quick: 60, brown: 70 },
      { errorWordIndex: 1 },
    );
    expect(extractCleanWordSplits(errLog).map((s) => s.word)).toEqual([
      "brown",
    ]);

    const bsLog = buildLogWithWordSplits(
      ["the", "quick", "brown", "fox"],
      { quick: 60, brown: 70 },
      { backspaceWordIndex: 2 },
    );
    expect(extractCleanWordSplits(bsLog).map((s) => s.word)).toEqual(["quick"]);

    const pauseLog = buildLogWithWordSplits(
      ["the", "quick", "brown", "fox"],
      { quick: 600, brown: 70 }, // quick = 6*600 = 3600ms > 3000ms
    );
    expect(extractCleanWordSplits(pauseLog).map((s) => s.word)).toEqual([
      "brown",
    ]);

    expect(
      extractCleanWordSplits(
        buildLogWithWordSplits(["the", "quick", "end"], {}, { aborted: true }),
      ),
    ).toEqual([]);
    expect(
      extractCleanWordSplits(
        buildLogWithWordSplits(
          ["the", "quick", "end"],
          {},
          { source: "drill" },
        ),
      ),
    ).toEqual([]);
    expect(
      extractCleanWordSplits(
        buildLogWithWordSplits(
          ["the", "quick", "end"],
          {},
          { source: "cold_check" },
        ),
      ),
    ).toEqual([]);
  });

  it("uses 20th percentile of the last 20 clean splits (not raw minimum) so lucky outliers don't drift bestSplitMs", () => {
    const logs: RawLogV1_1[] = [];
    // 25 runs for "should" (len 6 + space = 7 chars):
    // First 5 runs are super slow (ignored after window rolls past 20)
    // Next 20 runs are steady 70ms/char = 490ms EXCEPT one lucky 40ms/char = 280ms outlier.
    for (let i = 0; i < 25; i += 1) {
      let mpc = 70;
      if (i < 5) mpc = 120;
      else if (i === 10) mpc = 40; // single lucky 280ms outlier
      logs.push(
        buildLogWithWordSplits(
          ["the", "should", "end"],
          { should: mpc },
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1X0${String(i).padStart(2, "0")}`,
            startedAt: Date.UTC(2026, 11, 1) + i * 1000,
          },
        ),
      );
    }

    const res = computeSumOfBest(logs, ["should"]);
    const stats = res.wordSplits.get("should");
    expect(stats).toBeDefined();
    expect(stats?.sampleCount).toBe(20);
    // Raw min would be 280ms, while 20th percentile of [280, 490 x 19] stays at 490ms.
    expect(stats?.bestSplitMs).toBeCloseTo(490, 5);
    expect(res.measuredWordCount).toBe(1);
    expect(res.totalWordCount).toBe(1);
    // 12000 / (490 / 7) = 12000 / 70 = 171.4 wpm
    expect(res.sumOfBestWpm).toBeCloseTo(171.4, 1);
  });

  it("enforces MIN_CLEAN_SPLITS = 5 and falls back to median ms/char for unmeasured words", () => {
    const logs: RawLogV1_1[] = [];
    for (let i = 0; i < MIN_CLEAN_SPLITS; i += 1) {
      logs.push(
        buildLogWithWordSplits(
          ["the", "should", "end"],
          { should: 50 },
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1Y0${i}`,
            startedAt: Date.UTC(2026, 11, 1) + i * 1000,
          },
        ),
      );
    }
    // Only 4 clean splits for "quick" (below MIN_CLEAN_SPLITS = 5)
    for (let i = 0; i < MIN_CLEAN_SPLITS - 1; i += 1) {
      logs.push(
        buildLogWithWordSplits(
          ["the", "quick", "end"],
          { quick: 50 },
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1Z0${i}`,
            startedAt: Date.UTC(2026, 11, 2) + i * 1000,
          },
        ),
      );
    }

    const res = computeSumOfBest(logs, ["should", "quick", "other"]);
    expect(res.measuredWordCount).toBe(1);
    expect(res.totalWordCount).toBe(3);
    expect(res.wordSplits.has("should")).toBe(true);
    expect(res.wordSplits.has("quick")).toBe(false);
    expect(res.medianMsPerChar).toBeCloseTo(50, 5);
    expect(res.sumOfBestWpm).toBeCloseTo(240, 1);
  });

  it("excludes drill and cold_check logs from computeSumOfBest", () => {
    const logs: RawLogV1_1[] = [];
    for (let i = 0; i < MIN_CLEAN_SPLITS; i += 1) {
      logs.push(
        buildLogWithWordSplits(
          ["the", "should", "end"],
          { should: 10 }, // impossibly fast drill/cold_check logs
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1D0${i}`,
            startedAt: Date.UTC(2026, 11, 1) + i * 1000,
            source: i % 2 === 0 ? "drill" : "cold_check",
          },
        ),
      );
    }
    const res = computeSumOfBest(logs, ["should"]);
    expect(res.sumOfBestWpm).toBeNull();
    expect(res.measuredWordCount).toBe(0);
    expect(res.wordSplits.size).toBe(0);
  });

  it("findCostliestWordInRun returns the largest positive gap > 10ms or null", () => {
    const logs: RawLogV1_1[] = [];
    for (let i = 0; i < MIN_CLEAN_SPLITS; i += 1) {
      logs.push(
        buildLogWithWordSplits(
          ["the", "should", "quick", "end"],
          { should: 50, quick: 50 }, // should=350ms, quick=300ms
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1W0${i}`,
            startedAt: Date.UTC(2026, 11, 1) + i * 1000,
          },
        ),
      );
    }
    const { wordSplits } = computeSumOfBest(logs);

    // Run where "should" is +42ms slow (56*7=392 vs 350) and "quick" is +18ms slow
    const slowRun = buildLogWithWordSplits(["the", "should", "quick", "end"], {
      should: 56,
      quick: 53,
    });
    expect(findCostliestWordInRun(slowRun, wordSplits)).toEqual({
      word: "should",
      costMs: 42,
      runSplitMs: 392,
      bestSplitMs: 350,
    });

    // Run at exact best pace (0ms gap <= 10ms threshold)
    const fastRun = buildLogWithWordSplits(["the", "should", "quick", "end"], {
      should: 50,
      quick: 50,
    });
    expect(findCostliestWordInRun(fastRun, wordSplits)).toBeNull();
  });
});
