import { describe, expect, it } from "vitest";
import {
  computeSumOfBest,
  extractCleanWordSplits,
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
  it("extracts clean splits after word 0 from completed and aborted free logs, skipping errors, backspaces, pauses >3000ms, drill, and cold_check", () => {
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

    // Aborted "free" log still contributes its clean completed words
    const abortedFreeLog = buildLogWithWordSplits(
      ["the", "quick", "brown", "fox"],
      { quick: 60, brown: 70 },
      { aborted: true },
    );
    expect(extractCleanWordSplits(abortedFreeLog)).toEqual([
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

  it("uses best (min) of a fixed 20-split rolling window so old outliers expire with zero N-drift", () => {
    const logs: RawLogV1_1[] = [];
    // Run 0 has an early lucky outlier (40ms/char = 280ms for "should").
    // Runs 1..20 are steady 70ms/char = 490ms.
    // Once run 20 enters the fixed 20-split window, run 0 rolls off and bestSplitMs
    // returns to 490ms instead of drifting permanently to 280ms.
    for (let i = 0; i < 21; i += 1) {
      const mpc = i === 0 ? 40 : 70;
      logs.push(
        buildLogWithWordSplits(
          ["the", "should", "end"],
          { should: mpc },
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1X0${String(i).padStart(2, "0")}`,
            startedAt: Date.UTC(2026, 11, 1) + i * 1000,
            aborted: i % 2 === 1, // mix of completed and aborted free runs
          },
        ),
      );
    }

    // At 20 runs (run 0 still in window), bestSplitMs is 280ms
    const at20 = computeSumOfBest(logs.slice(0, 20), ["should"]);
    expect(at20.wordSplits.get("should")?.bestSplitMs).toBe(280);
    expect(at20.wordSplits.get("should")?.sampleCount).toBe(20);

    // At 21 runs (run 0 rolled off), bestSplitMs returns to 490ms (zero N-drift)
    const at21 = computeSumOfBest(logs, ["should"]);
    expect(at21.wordSplits.get("should")?.sampleCount).toBe(20);
    expect(at21.wordSplits.get("should")?.bestSplitMs).toBe(490);
    expect(at21.measuredWordCount).toBe(1);
    expect(at21.totalWordCount).toBe(1);
    // 12000 / (490 / 7) = 12000 / 70 = 171.4 wpm
    expect(at21.sumOfBestWpm).toBeCloseTo(171.4, 1);
  });

  it("enforces MIN_CLEAN_SPLITS = 20 and falls back to median ms/char for unmeasured words", () => {
    expect(MIN_CLEAN_SPLITS).toBe(20);
    const logs: RawLogV1_1[] = [];
    for (let i = 0; i < MIN_CLEAN_SPLITS; i += 1) {
      logs.push(
        buildLogWithWordSplits(
          ["the", "should", "end"],
          { should: 50 },
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1Y${String(i).padStart(3, "0")}`,
            startedAt: Date.UTC(2026, 11, 1) + i * 1000,
          },
        ),
      );
    }
    // Only 19 clean splits for "quick" (below MIN_CLEAN_SPLITS = 20)
    for (let i = 0; i < MIN_CLEAN_SPLITS - 1; i += 1) {
      logs.push(
        buildLogWithWordSplits(
          ["the", "quick", "end"],
          { quick: 50 },
          {
            logId: `01JDM8Z6N3K8Q7M4W2P9V1Z${String(i).padStart(3, "0")}`,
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
            logId: `01JDM8Z6N3K8Q7M4W2P9V1D${String(i).padStart(3, "0")}`,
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
});
