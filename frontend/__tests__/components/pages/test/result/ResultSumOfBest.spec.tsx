import type { KeyEventV1_1, RawLogV1_1 } from "@monkeytype/analysis";

import { render, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CompletedResult } from "../../../../../src/ts/states/test";

import { analysisStorage } from "../../../../../src/ts/analysis/storage";
import { ResultSumOfBest } from "../../../../../src/ts/components/pages/test/result/ResultSumOfBest";
import { setIsScreenshotting } from "../../../../../src/ts/states/core";

function makeFreeLog(
  idx: number,
  startedAt: number,
  msPerCharByWord: Record<string, number>,
  aborted = false,
): RawLogV1_1 {
  const words = ["the", "should", "end"];
  const events: KeyEventV1_1[] = [];
  let t = 0;
  for (let wi = 0; wi < words.length; wi += 1) {
    const word = words[wi] ?? "";
    const mpc = msPerCharByWord[word] ?? 50;
    for (const ch of word) {
      events.push({
        t,
        d: 40,
        code: `Key${ch.toUpperCase()}`,
        key: ch,
      });
      t += mpc;
    }
    if (wi < words.length - 1) {
      events.push({ t, d: 40, code: "Space", key: " " });
      const nextWord = words[wi + 1] ?? "";
      t += msPerCharByWord[nextWord] ?? 50;
    }
  }

  return {
    v: "1.1",
    logId: `01JDM9Z6N3K8Q7M4W2P9S0B${String(idx).padStart(3, "0")}`,
    aborted,
    startedAt,
    appVersion: "test",
    clock: "event.timeStamp",
    previewMs: 100,
    platform: "mac",
    settings: {
      stopOnError: false,
      blindMode: false,
      lazyMode: false,
      emulatedLayout: null,
      source: "free",
    },
    goal: {
      mode: "words",
      mode2: 10,
      language: "english",
      kind: "peak",
    },
    target: words.join(" "),
    events,
  };
}

const FAKE_RESULT = {
  language: "english",
  timestamp: Date.UTC(2026, 11, 28),
} as CompletedResult;

describe("ResultSumOfBest", () => {
  beforeEach(async () => {
    setIsScreenshotting(false);
    await analysisStorage.clearAll();
  });

  afterEach(async () => {
    await analysisStorage.clearAll();
    vi.restoreAllMocks();
  });

  it("renders clean sum of best WPM using completed and aborted free logs, omitting coverage at >=95%", async () => {
    const base = Date.UTC(2026, 11, 28);
    for (let i = 0; i < 20; i += 1) {
      await analysisStorage.saveLog(
        makeFreeLog(i, base + i * 1000, { should: 50 }, i % 2 === 1),
      );
    }

    const { container } = render(() => (
      <ResultSumOfBest result={FAKE_RESULT} wordList={["should"]} />
    ));

    await waitFor(() => {
      const el = container.querySelector('[data-ui-element="resultSumOfBest"]');
      expect(el).not.toBeNull();
      expect(el?.textContent).toBe("sum of best 240 wpm");
    });
  });

  it("shows subtle coverage note when measuredWordCount is below 95% of wordList", async () => {
    const base = Date.UTC(2026, 11, 28);
    for (let i = 0; i < 20; i += 1) {
      await analysisStorage.saveLog(
        makeFreeLog(i, base + i * 1000, { should: 50 }),
      );
    }

    const { container } = render(() => (
      <ResultSumOfBest result={FAKE_RESULT} wordList={["should", "other"]} />
    ));

    await waitFor(() => {
      const el = container.querySelector('[data-ui-element="resultSumOfBest"]');
      expect(el).not.toBeNull();
      expect(el?.textContent).toBe("sum of best 240 wpm (1/2 words)");
    });
  });

  it("renders nothing when fewer than 20 clean splits exist", async () => {
    const base = Date.UTC(2026, 11, 28);
    for (let i = 0; i < 19; i += 1) {
      await analysisStorage.saveLog(
        makeFreeLog(i, base + i * 1000, { should: 50 }),
      );
    }

    const { container } = render(() => (
      <ResultSumOfBest result={FAKE_RESULT} wordList={["should"]} />
    ));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      container.querySelector('[data-ui-element="resultSumOfBest"]'),
    ).toBeNull();
  });
});
