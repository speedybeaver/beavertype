import { describe, expect, it } from "vitest";
import {
  accumulate,
  align,
  ANSI_KEY_GEOMETRY,
  attribute,
  buildEmpiricalFingerGraph,
  buildWordlistIndex,
  collapseWindowedStats,
  createWordPicker,
  DEFAULT_ADAPTIVE_POLICY,
  evaluateCnsFatigue,
  evaluateGoldilocks,
  extractCutsceneClip,
  extractWordCutsceneClip,
  imputeRecoveryMs,
  INITIAL_ADAPTIVE_SESSION,
  mergeStats,
  onTestAborted,
  onTestCompleted,
  physicalKeyDistance,
  resolveKeyLabels,
  resolveSession,
  selectTargets,
  SPACE_TOKEN,
  STATS_SCHEMA_VERSION,
  toIsoWeekKey,
  type AdaptiveRunRecord,
  type BottleneckItem,
  type ChunkBucketStats,
  type CodePairBucketStats,
  type KeyEventV1_1,
  type OverallDiagnostics,
  type RawLogV1_1,
  type TransitionBucketStats,
  type WeekBucket,
  type WindowedStats,
} from "../src/index";
import { charCodeFor, makeTestLog } from "./fixtures";

/** mulberry32 seeded rng. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Types `text` with per-key [iki, hold] (iki of first key ignored). */
function timed(
  text: string,
  steps: readonly (readonly [number, number])[],
): KeyEventV1_1[] {
  let t = 0;
  return Array.from(text, (ch, i) => {
    const [iki, hold] = steps[i] ?? [100, 60];
    if (i > 0) t += iki;
    return { t, d: hold, code: charCodeFor(ch), key: ch };
  });
}

const uniform = (text: string, iki = 100, hold = 60): KeyEventV1_1[] =>
  timed(
    text,
    Array.from(text, () => [iki, hold] as const),
  );

function weekOf(stats: WindowedStats): WeekBucket {
  const bucket = Object.values(stats.weeks)[0];
  if (bucket === undefined) throw new Error("no week");
  return bucket;
}

function pair(
  rolloverCount: number,
  rolloverN: number,
  meanFlightMs: number,
): CodePairBucketStats {
  return {
    n: rolloverN,
    rolloverCount,
    rolloverN,
    sumFlightMs: meanFlightMs * rolloverN,
    flightN: rolloverN,
  };
}

describe("Draft 2 stats: directed codePairs, codeToKey, unrecoveredErrs", () => {
  it("accumulates directed physical pairs only on clean pairs (D->E != E->D)", () => {
    // "de": d hold 40, e after 100ms -> flight 60, no overlap.
    // "ed": e hold 80, d after 50ms -> overlap (roll).
    const events = timed("de ed", [
      [0, 40],
      [100, 40],
      [100, 40],
      [100, 80],
      [50, 40],
    ]);
    const stats = accumulate(align(makeTestLog({ target: "de ed", events })));
    const pairs = weekOf(stats).codePairs ?? {};
    expect(pairs["KeyD->KeyE"]).toEqual({
      n: 1,
      rolloverCount: 0,
      rolloverN: 1,
      sumFlightMs: 60,
      flightN: 1,
    });
    expect(pairs["KeyE->KeyD"]).toMatchObject({ rolloverCount: 1, n: 1 });
    expect(pairs["KeyE->Space"]?.n).toBe(1);
    expect(pairs["Space->KeyE"]?.n).toBe(1);
    expect(weekOf(stats).codeToKey?.["KeyE"]).toEqual({ e: 2 });
  });

  it("skips pairs touching an error keystroke", () => {
    // "tje": j is a substitution for h
    const events = uniform("tje");
    const stats = accumulate(align(makeTestLog({ target: "the", events })));
    expect(Object.keys(weekOf(stats).codePairs ?? {})).toEqual([]);
  });

  it("counts unrecoveredErrs only for never-fixed, never-deleted errors", () => {
    const unfixed = accumulate(
      align(makeTestLog({ target: "the", events: uniform("tje") })),
    );
    expect(weekOf(unfixed).transitions["th"]?.unrecoveredErrs).toBe(1);

    // two errors in "quick", wiped by Alt+Backspace and retyped: never unrecovered
    const events: KeyEventV1_1[] = [
      ...uniform("the "),
      { t: 400, d: 50, code: "KeyQ", key: "q" },
      { t: 450, d: 50, code: "KeyX", key: "x" },
      { t: 500, d: 50, code: "KeyZ", key: "z" },
      { t: 580, d: 80, code: "AltLeft", key: "Alt" },
      { t: 600, d: 40, code: "Backspace", key: "Backspace" },
      ...timed("quick", [
        [0, 50],
        [50, 50],
        [50, 50],
        [50, 50],
        [50, 50],
      ]).map((e) => ({ ...e, t: e.t + 660 })),
    ];
    const aligned = align(
      makeTestLog({ platform: "mac", target: "the quick", events }),
    );
    expect(
      aligned.trace.some(
        (k) => k.error !== null && k.errRecoveryMs === null && k.wasDeleted,
      ),
    ).toBe(true);
    const stats = accumulate(aligned);
    const total = Object.values(weekOf(stats).transitions).reduce(
      (acc, t) => acc + (t.unrecoveredErrs ?? 0),
      0,
    );
    expect(total).toBe(0);
  });

  it("exports a bumped STATS_SCHEMA_VERSION", () => {
    expect(STATS_SCHEMA_VERSION).toBe(2);
  });
});

describe("Draft 2 stats: single-word 3-char chunks", () => {
  it("accumulates abc / ␣ab / ab␣ with clean 2-step durations and skips a␣b", () => {
    const stats = accumulate(
      align(makeTestLog({ target: "the cat", events: uniform("the cat") })),
    );
    const chunks = weekOf(stats).chunks ?? {};
    expect(Object.keys(chunks).sort()).toEqual(
      ["cat", `he${SPACE_TOKEN}`, "the", `${SPACE_TOKEN}ca`].sort(),
    );
    for (const c of Object.values(chunks)) {
      expect(c).toMatchObject({ n: 1, cleanN: 1, sumDurationMs: 200, errs: 0 });
    }
  });

  it("pause-filters chunk durations like bigrams", () => {
    const events = timed("the cat", [
      [0, 60],
      [100, 60],
      [100, 60],
      [100, 60],
      [100, 60],
      [1000, 60], // 'a' paused
      [100, 60],
    ]);
    const chunks =
      weekOf(accumulate(align(makeTestLog({ target: "the cat", events }))))
        .chunks ?? {};
    expect(chunks[`${SPACE_TOKEN}ca`]).toBeUndefined();
    expect(chunks["cat"]).toMatchObject({ n: 1, cleanN: 0, sumDurationMs: 0 });
  });

  it("stays associative/commutative across mergeStats and decays with collapse", () => {
    const mk = (target: string, week: number): WindowedStats =>
      accumulate(
        align(
          makeTestLog({
            target,
            events: uniform(target, 90 + week),
            startedAt: Date.UTC(2026, 10, 2 + 7 * week),
          }),
        ),
      );
    const a = mk("the cat", 0);
    const b = mk("then the", 1);
    const c = mk("cat the", 1);
    const left = mergeStats(mergeStats(a, b), c);
    expect(mergeStats(a, mergeStats(b, c))).toEqual(left);
    expect(mergeStats(c, mergeStats(b, a))).toEqual(left);

    const collapsed = collapseWindowedStats(left, { halfLifeWeeks: 1 });
    const the = collapsed.chunks["the"];
    // 1 rep a week back at weight 0.5 + 3 reps in the reference week
    expect(the?.rawN).toBe(4);
    expect(the?.n).toBeCloseTo(3.5);
    expect(collapsed.codePairs["KeyT->KeyH"]?.n).toBeCloseTo(3.5);
  });
});

describe("Draft 2 backwards compatibility", () => {
  function stripDraft2(stats: WindowedStats): WindowedStats {
    const weeks: WindowedStats["weeks"] = {};
    for (const [k, w] of Object.entries(stats.weeks)) {
      const transitions: Record<string, TransitionBucketStats> = {};
      for (const [tk, t] of Object.entries(w.transitions)) {
        const {
          unrecoveredErrs: _u,
          nTransALate: _a,
          nOmitSlowBridge: _s,
          ...rest
        } = t;
        transitions[tk] = rest;
      }
      weeks[k] = { week: w.week, meta: w.meta, transitions };
    }
    return { v: "1.1", weeks };
  }

  it("merges, collapses and attributes old stats lacking Draft 2 fields", () => {
    const fresh = accumulate(
      align(makeTestLog({ target: "the", events: uniform("tje") })),
    );
    const old = stripDraft2(fresh);
    const merged = mergeStats(old, old);
    expect(weekOf(merged).codePairs).toBeUndefined();
    expect(weekOf(merged).chunks).toBeUndefined();
    expect(weekOf(merged).transitions["th"]?.unrecoveredErrs).toBeUndefined();
    const collapsed = collapseWindowedStats(merged);
    expect(collapsed.codePairs).toEqual({});
    expect(collapsed.chunks).toEqual({});
    expect(() => attribute(merged)).not.toThrow();

    const mixed = mergeStats(old, fresh);
    expect(weekOf(mixed).chunks).toEqual(weekOf(fresh).chunks);
    expect(weekOf(mixed).transitions["th"]?.unrecoveredErrs).toBe(1);
  });
});

describe("keyboard geometry", () => {
  it("measures physical key distance in key-widths", () => {
    expect(physicalKeyDistance("KeyD", "KeyE")).toBeCloseTo(
      Math.hypot(0.25, 1),
    );
    expect(physicalKeyDistance("KeyC", "KeyE")).toBeLessThanOrEqual(2.2);
    expect(physicalKeyDistance("KeyQ", "KeyP")).toBe(9);
    expect(physicalKeyDistance("KeyD", "Nope")).toBeNull();
    expect(ANSI_KEY_GEOMETRY["Space"]?.row).toBe(5);
  });

  it("resolves dominant observed labels with ANSI fallback (emulated layouts)", () => {
    const stats: WindowedStats = {
      v: "1.1",
      weeks: {
        "2026-W01": {
          week: "2026-W01",
          meta: weekOf(createLikeMeta()).meta,
          transitions: {},
          codeToKey: { KeyS: { r: 9, s: 1 }, KeyD: { s: 4 } },
        },
      },
    };
    const labels = resolveKeyLabels(stats);
    expect(labels["KeyS"]).toBe("r");
    expect(labels["KeyD"]).toBe("s");
    expect(labels["KeyQ"]).toBe("q");
  });
});

function createLikeMeta(): WindowedStats {
  return accumulate(align(makeTestLog()));
}

describe("buildEmpiricalFingerGraph", () => {
  it("keeps D->E collision directional when E->D is a proven roll", () => {
    const graph = buildEmpiricalFingerGraph({
      "KeyD->KeyE": pair(0, 10, 40),
      "KeyE->KeyD": pair(6, 10, -20),
    });
    expect(graph.cliques).toEqual([]);
    expect(graph.keyToClique).toEqual({});
    expect(graph.directionalCollisions).toEqual([
      expect.objectContaining({
        fromCode: "KeyD",
        toCode: "KeyE",
        forwardRolloverRatio: 0,
        reverseRolloverRatio: 0.6,
        confidence: "high",
      }),
    ]);
    expect(graph.collisions).toHaveLength(1);
    expect(graph.collisions[0]?.cliqueId).toBeNull();
  });

  it("separates alt-fingered E from a C—D clique", () => {
    const graph = buildEmpiricalFingerGraph({
      "KeyC->KeyD": pair(0, 8, 45),
      "KeyD->KeyC": pair(0, 8, 50),
      "KeyC->KeyE": pair(0, 8, 40),
      "KeyE->KeyC": pair(6, 10, -10),
    });
    expect(graph.cliques).toEqual([
      {
        id: "KeyC+KeyD",
        codes: ["KeyC", "KeyD"],
        confidence: "medium",
        meanFlightMs: 47.5,
      },
    ]);
    expect(graph.keyToClique["KeyE"]).toBeUndefined();
    expect(graph.directionalCollisions.map((d) => d.toCode)).toEqual(["KeyE"]);
  });

  it("applies the Beta(1,1) threshold: 0/5 and 1/11 pass, 1/5 fails", () => {
    const one = (p: CodePairBucketStats): number =>
      buildEmpiricalFingerGraph({ "KeyF->KeyR": p }).collisions.length;
    expect(one(pair(0, 5, 30))).toBe(1);
    expect(one(pair(0, 6, 30))).toBe(1);
    expect(one(pair(1, 11, 30))).toBe(1);
    expect(one(pair(1, 5, 30))).toBe(0);
    expect(one(pair(0, 4, 30))).toBe(0); // < 5 samples
    expect(one(pair(0, 5, 20))).toBe(0); // flight < 25ms
    expect(
      buildEmpiricalFingerGraph({ "KeyQ->KeyP": pair(0, 10, 60) }).collisions,
    ).toEqual([]); // too far apart
  });

  it("prices estimatedWpmTax only when the user's speed is known", () => {
    const pairs = {
      "KeyD->KeyE": pair(0, 10, 60),
      "KeyE->KeyD": pair(0, 10, 60),
      "KeyA->KeyL": pair(9, 10, -30),
    };
    expect(
      buildEmpiricalFingerGraph(pairs).collisions[0]?.estimatedWpmTax,
    ).toBe(0);
    const taxed = buildEmpiricalFingerGraph(pairs, {
      diagnostics: { trimmedWpm: 100 },
    });
    expect(taxed.collisions[0]?.estimatedWpmTax).toBeGreaterThan(0);
    expect(taxed.collisions[0]?.cliqueId).toBe("KeyD+KeyE");
  });
});

function transitionStats(
  n: number,
  meanIki: number,
  overrides: Partial<TransitionBucketStats> = {},
): TransitionBucketStats {
  return {
    n,
    nZeroIki: 0,
    ikiLogN: n,
    sumLogIki: n * Math.log(meanIki),
    sumLogIki2: n * Math.log(meanIki) ** 2,
    sumIkiMs: n * meanIki,
    rolloverCount: 0,
    rolloverN: 0,
    sumFlightMs: 0,
    flightN: 0,
    errs: 0,
    nTrans: 0,
    nOmit: 0,
    errRecoveryMs: 0,
    errRecoveryN: 0,
    isWordBoundary: false,
    ...overrides,
  };
}

function statsOf(
  transitions: Record<string, TransitionBucketStats>,
  chunks: NonNullable<WindowedStats["weeks"][string]["chunks"]> = {},
): WindowedStats {
  const meta = weekOf(createLikeMeta()).meta;
  return {
    v: "1.1",
    weeks: {
      "2026-W10": { week: "2026-W10", meta, transitions, chunks },
    },
  };
}

describe("attribute(): empirical-Bayes unrecoveredErrs pricing", () => {
  it("imputes recovery as shrinkage toward clamp(200 + 5*medIki, 350, 1200)", () => {
    expect(imputeRecoveryMs(0, 0, 10)).toBe(350);
    expect(imputeRecoveryMs(0, 0, 400)).toBe(1200);
    expect(imputeRecoveryMs(0, 0, 100)).toBe(700);
    // 10 observed recoveries averaging 400ms pull the 700ms prior toward 400
    expect(imputeRecoveryMs(4000, 10, 100)).toBeCloseTo((4000 + 5 * 700) / 15);
  });

  it("prices unrecovered errors into effectiveCostMs and treats missing as 0", () => {
    const base = {
      ab: transitionStats(100, 100, {
        errs: 10,
        errRecoveryMs: 4000,
        errRecoveryN: 10,
      }),
      cd: transitionStats(100, 100, { errs: 10, unrecoveredErrs: 10 }),
      ef: transitionStats(100, 100),
    };
    const diag = attribute(statsOf(base));
    const by = new Map(diag.bottlenecks.map((b) => [b.transition, b]));
    const imputed = imputeRecoveryMs(4000, 10, 100);
    expect(by.get("ab")?.effectiveCostMs).toBe(140);
    expect(by.get("cd")?.effectiveCostMs).toBeCloseTo(100 + imputed / 10, 1);
    expect(by.get("cd")?.unrecoveredErrs).toBe(10);
    expect(by.get("ef")?.effectiveCostMs).toBe(100);
    expect(by.get("ab")?.featureKind).toBe("bigram");
  });

  it("labels primary causes", () => {
    const diag = attribute(
      statsOf({
        ab: transitionStats(50, 120, {
          errs: 4,
          nTrans: 4,
          nTransALate: 3,
        }),
        cd: transitionStats(50, 120, { errs: 4, nTrans: 4, nTransALate: 0 }),
        ef: transitionStats(50, 120, { errs: 4, nOmit: 4, nOmitSlowBridge: 3 }),
        [`g${SPACE_TOKEN}`]: transitionStats(50, 120, {
          errs: 5,
          isWordBoundary: true,
        }),
        hi: transitionStats(50, 150),
      }),
    );
    const cause = (t: string): string | undefined =>
      diag.bottlenecks.find((b) => b.transition === t)?.primaryCause;
    expect(cause("ab")).toBe("upstream_drag");
    expect(cause("cd")).toBe("rollover_race");
    expect(cause("ef")).toBe("skip");
    expect(cause(`g${SPACE_TOKEN}`)).toBe("boundary_race");
    expect(cause("hi")).toBe("hesitation");
  });

  it("accepts the PeerFrontierPrior seam (unused in Draft 2)", () => {
    const stats = statsOf({ ab: transitionStats(20, 100) });
    expect(attribute(stats, undefined, { peerFrontierPrior: null })).toEqual(
      attribute(stats),
    );
  });
});

describe("attribute(): 3-char chunks", () => {
  const chunk = (cleanN: number, meanMs: number): ChunkBucketStats => ({
    n: cleanN,
    cleanN,
    sumDurationMs: cleanN * meanMs,
    errs: 0,
    errRecoveryMs: 0,
    errRecoveryN: 0,
    unrecoveredErrs: 0,
  });

  it("ranks only confident super-additive chunks", () => {
    const diag = attribute(
      statsOf(
        {
          in: transitionStats(100, 80),
          ng: transitionStats(100, 80),
          th: transitionStats(100, 70),
          he: transitionStats(100, 70),
          an: transitionStats(100, 90),
          nd: transitionStats(100, 90),
        },
        {
          ing: chunk(10, 200), // +40ms super-additive
          the: chunk(10, 130), // chunked: faster than its bigrams
          and: chunk(3, 300), // low confidence
        },
      ),
    );
    const chunks = diag.bottlenecks.filter((b) => b.featureKind === "chunk");
    expect(chunks.map((c) => c.transition)).toEqual(["ing"]);
    expect(chunks[0]).toMatchObject({
      superAdditiveMs: 40,
      ceilingMs: 160,
      slackMs: 40,
      primaryCause: "hesitation",
      confidence: "medium",
    });
    expect(chunks[0]?.estimatedWpmGain).toBeGreaterThan(0);
  });
});

function bottleneck(
  transition: string,
  overrides: Partial<BottleneckItem> = {},
): BottleneckItem {
  return {
    transition,
    isWordBoundary: transition.includes(SPACE_TOKEN),
    biomechanicalClass: "other",
    classificationSource: "fallback",
    rawN: 200,
    weightedN: 200,
    meanIkiMs: 100,
    geometricMeanIkiMs: 100,
    errorRate: 0,
    meanRecoveryMs: 0,
    effectiveCostMs: 100,
    ceilingMs: 50,
    slackMs: 50,
    frequencyShare: 0.01,
    rolloverRatio: null,
    meanFlightMs: null,
    msPerWordSaved: 1,
    estimatedWpmGain: 1,
    wpmGainLow: 0.5,
    wpmGainHigh: 1.5,
    confidence: "high",
    featureKind: Array.from(transition).length === 3 ? "chunk" : "bigram",
    ...overrides,
  };
}

function diagnostics(bottlenecks: BottleneckItem[]): OverallDiagnostics {
  return {
    completedTests: 50,
    abortedTests: 0,
    totalKeystrokes: 0,
    totalTransitions: 0,
    overallRolloverRatio: null,
    meanFlightMs: null,
    medianWpm: null,
    trimmedWpm: null,
    meanPreviewMs: null,
    estimatedPollingQuantumMs: null,
    overallConfidence: "high",
    wordBoundaryShare: 0,
    intraWordShare: 0,
    overallCeilingMs: null,
    classCeilingsMs: {},
    bottlenecks,
    wordEndMedianMs: null,
    wordStartMedianMs: null,
  };
}

const LETTERS = "etaoinshrdlucmfwypvbgkjqxz";
function makeWords(count: number, seed = 1): string[] {
  const rng = seeded(seed);
  const out = new Set<string>([
    ..."sing ring thing king wing bring sting cling swing fling".split(" "),
    ..."the then them they there these theme other thee theft".split(" "),
  ]);
  while (out.size < count) {
    const len = 1 + Math.floor(rng() * 9);
    let w = "";
    for (let i = 0; i < len; i += 1) {
      w += LETTERS[Math.floor(Math.pow(rng(), 2) * LETTERS.length)];
    }
    out.add(w);
  }
  return [...out];
}
const WORDS = makeWords(600);
const INDEX = buildWordlistIndex(WORDS);

describe("WordlistIndex + selectTargets with chunks", () => {
  it("indexes single-word chunks in O(1) feature -> length -> words buckets", () => {
    const idx = buildWordlistIndex(["sing", "ring", "a", "the"]);
    expect(idx.byTransition.get("ing")?.get(4)).toEqual([0, 1]);
    expect(idx.byTransition.get(`${SPACE_TOKEN}si`)?.get(4)).toEqual([0]);
    expect(idx.byTransition.get(`he${SPACE_TOKEN}`)?.get(3)).toEqual([3]);
    expect(idx.poolSize.get("ing")).toBe(2);
    expect(idx.byTransition.has(`${SPACE_TOKEN}a${SPACE_TOKEN}`)).toBe(false);
  });

  it("never bundles a chunk with its constituents and caps chunk targets", () => {
    const pool = [
      "ing",
      "ng",
      "in",
      `${SPACE_TOKEN}th`,
      `${SPACE_TOKEN}t`,
      "th",
      "the",
      "he",
      "et",
      "ea",
    ].filter((f) => (INDEX.poolSize.get(f) ?? 0) >= 8);
    expect(pool).toContain("ing");
    expect(pool).toContain("the");
    const d = diagnostics(pool.map((t) => bottleneck(t)));
    let chunkSeen = false;
    for (let s = 0; s < 300; s += 1) {
      const picked = selectTargets(d, INDEX, { rng: seeded(s) }).map(
        (t) => t.transition,
      );
      expect(picked.length).toBeGreaterThanOrEqual(2);
      expect(picked.length).toBeLessThanOrEqual(4);
      for (const a of picked) {
        for (const b of picked) {
          if (a !== b) expect(a.includes(b)).toBe(false);
        }
      }
      const chunkCount = picked.filter(
        (t) => Array.from(t).length === 3,
      ).length;
      expect(chunkCount).toBeLessThanOrEqual(
        DEFAULT_ADAPTIVE_POLICY.maxChunkTargets,
      );
      if (chunkCount > 0) chunkSeen = true;
    }
    expect(chunkSeen).toBe(true);
  });

  it("keeps word-length parity with mixed bigram + chunk targets (Monte Carlo)", () => {
    const N = 20_000;
    const hist = (words: string[]): Map<number, number> => {
      const h = new Map<number, number>();
      for (const w of words) h.set(w.length, (h.get(w.length) ?? 0) + 1);
      return h;
    };
    const probe = hist(
      createWordPicker({ index: INDEX, p: 0, rng: seeded(11) }).pickText(N),
    );
    const adaptivePicker = createWordPicker({
      index: INDEX,
      p: 0.35,
      targets: [
        { transition: "ing", weight: 2 },
        { transition: "th", weight: 1 },
        { transition: `${SPACE_TOKEN}e`, weight: 1 },
      ],
      rng: seeded(12),
    });
    const adaptiveWords = adaptivePicker.pickText(N);
    const adaptive = hist(adaptiveWords);
    for (const len of new Set([...probe.keys(), ...adaptive.keys()])) {
      const a = (adaptive.get(len) ?? 0) / N;
      const b = (probe.get(len) ?? 0) / N;
      expect(Math.abs(a - b)).toBeLessThan(0.015);
    }
    const share = (words: string[]): number =>
      words.filter((w) => w.includes("ing")).length / N;
    const probeWords = createWordPicker({
      index: INDEX,
      p: 0,
      rng: seeded(13),
    }).pickText(N);
    expect(share(adaptiveWords)).toBeGreaterThan(3 * share(probeWords));
  });
});

const run = (
  kind: AdaptiveRunRecord["kind"],
  aborted: boolean,
  accuracy: number | null = 0.98,
  meanIkiMs: number | null = 100,
): AdaptiveRunRecord => ({ kind, aborted, accuracy, meanIkiMs });

const repeat = <T>(n: number, f: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => f(i));

describe("evaluateGoldilocks", () => {
  it("needs >= 5 probe runs before the abort delta (relative to probe) fires", () => {
    // adaptive aborts 4/15 (0.27); probe baseline 0 -> delta 0.27 > 0.15
    const adaptive = repeat(15, (i) => run("adaptive", i % 4 === 0));
    const four = evaluateGoldilocks([
      ...repeat(4, () => run("probe", false)),
      ...adaptive,
    ]);
    expect(four.backoffActive).toBe(false);
    const five = evaluateGoldilocks([
      ...repeat(5, () => run("probe", false)),
      ...adaptive,
    ]);
    expect(five).toMatchObject({
      backoffActive: true,
      reason: "abort_delta",
      effectiveP: 0.2,
    });
    // same adaptive abort rate is fine when the user aborts probes just as often
    const relative = evaluateGoldilocks([
      ...repeat(15, (i) => run("probe", i % 5 === 0)),
      ...adaptive,
    ]);
    expect(relative.backoffActive).toBe(false);
    expect(relative.effectiveP).toBe(0.35);
  });

  it("backs off on accuracy < 0.96 only after 5 completed adaptive runs", () => {
    expect(
      evaluateGoldilocks(repeat(4, () => run("adaptive", false, 0.9)))
        .backoffActive,
    ).toBe(false);
    expect(
      evaluateGoldilocks(repeat(5, () => run("adaptive", false, 0.9))).reason,
    ).toBe("low_accuracy");
  });

  it("reports the trailing adaptive abort streak (probe runs don't break it)", () => {
    const runs = [
      run("adaptive", false),
      ...repeat(6, () => run("adaptive", true)),
      run("probe", false),
      ...repeat(4, () => run("adaptive", true)),
    ];
    expect(evaluateGoldilocks(runs)).toMatchObject({
      abortStreak: 10,
      reason: "abort_streak",
      effectiveP: 0.2,
    });
  });
});

describe("evaluateCnsFatigue", () => {
  const steady = (n: number): AdaptiveRunRecord[] =>
    repeat(n, () => run("adaptive", false, 0.97));

  it("never fires on IKI slowdown alone", () => {
    const runs = [
      ...steady(15),
      ...repeat(15, () => run("adaptive", false, 0.97, 140)),
    ];
    expect(evaluateCnsFatigue(runs)).toEqual({ fatigued: false, reason: null });
  });

  it("fires on slowdown paired with a +2pp charErr rise", () => {
    const runs = [
      ...steady(15),
      ...repeat(15, () => run("adaptive", false, 0.945, 120)),
    ];
    expect(evaluateCnsFatigue(runs).reason).toBe("slowdown_with_errors");
  });

  it("fires on a +3pp charErr jump, but not before 20 session runs", () => {
    const late = repeat(15, () => run("adaptive", false, 0.93));
    expect(evaluateCnsFatigue([...steady(4), ...late]).fatigued).toBe(false);
    expect(evaluateCnsFatigue([...steady(15), ...late]).reason).toBe(
      "error_spike",
    );
  });

  it("fires on a worsening abort rate or a 12-run abort streak", () => {
    const worse = [
      ...steady(15),
      ...repeat(15, (i) => run("adaptive", i % 4 === 0)),
    ];
    expect(evaluateCnsFatigue(worse).reason).toBe("abort_rate");
    const streak = [...steady(15), ...repeat(12, () => run("adaptive", true))];
    expect(evaluateCnsFatigue(streak).fatigued).toBe(true);
  });
});

describe("session: maxAbortStreak re-roll", () => {
  const pool = ["ee", "et", "te", "ea", "ta", "at", "ti", "it", "ie"].filter(
    (f) => (INDEX.poolSize.get(f) ?? 0) >= 8,
  );
  const d = diagnostics(pool.map((t) => bottleneck(t)));
  const base = { goalKey: "g|time|30|english", diagnostics: d, index: INDEX };

  it("re-rolls fresh targets at p = 0.20 after 10 aborts, keeping kind adaptive", () => {
    let seed = 0;
    let r = resolveSession(INITIAL_ADAPTIVE_SESSION, {
      ...base,
      now: 0,
      rng: seeded(seed),
    });
    while (r.lock.kind !== "adaptive") {
      seed += 1;
      r = resolveSession(INITIAL_ADAPTIVE_SESSION, {
        ...base,
        now: 0,
        rng: seeded(seed),
      });
    }
    const first = r.lock;
    expect(first.p).toBe(0.35);
    let state = r.state;
    for (let i = 1; i <= 9; i += 1) {
      state = onTestAborted(state, i * 1000);
      r = resolveSession(state, { ...base, now: i * 1000 + 1, rng: seeded(i) });
      expect(r.lock).toBe(first);
      state = r.state;
    }
    state = onTestAborted(state, 10_000);
    expect(state.abortStreak).toBe(10);
    r = resolveSession(state, { ...base, now: 10_001, rng: seeded(99) });
    expect(r.lock.kind).toBe("adaptive");
    expect(r.lock.p).toBe(0.2);
    const before = new Set(first.targets.map((t) => t.transition));
    expect(r.lock.targets.some((t) => !before.has(t.transition))).toBe(true);
    expect(r.state.abortStreak).toBe(0);
    expect(onTestCompleted(r.state, 11_000).abortStreak).toBe(0);
  });

  it("applies Goldilocks / CNS fatigue backoff to fresh adaptive locks", () => {
    const fatigued = [
      ...repeat(15, () => run("adaptive", false, 0.97)),
      ...repeat(15, () => run("adaptive", false, 0.9)),
    ];
    for (let s = 0; s < 30; s += 1) {
      const { lock } = resolveSession(INITIAL_ADAPTIVE_SESSION, {
        ...base,
        now: 0,
        rng: seeded(s),
        sessionRuns: fatigued,
      });
      if (lock.kind === "adaptive") expect(lock.p).toBe(0.2);
    }
  });
});

describe("cutscene extractor", () => {
  const log = (
    logId: string,
    target: string,
    events: KeyEventV1_1[],
    startedAt = Date.UTC(2026, 10, 30),
  ): RawLogV1_1 => makeTestLog({ logId, target, events, startedAt });

  it("finds an error rep plus the fastest clean comparison, newest-first", () => {
    const clean = log("CLEAN", "the then", uniform("the then", 80));
    const slow = log("SLOW", "the then", uniform("the then", 150));
    const err = log("ERR", "the", uniform("tje"));
    const graph = buildEmpiricalFingerGraph({
      "KeyT->KeyH": pair(0, 10, 40),
      "KeyH->KeyT": pair(0, 10, 40),
    });
    const clip = extractCutsceneClip([err, clean, slow], "th", graph);
    expect(clip).toMatchObject({
      feature: "th",
      word: "the",
      sourceLogId: "ERR",
    });
    expect(clip?.events.some((e) => e.isError)).toBe(true);
    expect(clip?.bestComparison).toMatchObject({
      sourceLogId: "CLEAN",
      word: "the",
      label: "Your fastest clean th",
    });
    expect(clip?.bestComparison?.events.map((e) => e.cliqueId)).toEqual([
      "KeyH+KeyT",
      "KeyH+KeyT",
    ]);
    expect(clip?.bestComparison?.events[1]?.tRelMs).toBe(80);
  });

  it("respects maxLogsToScan and stops early once satisfied", () => {
    const touched = new Set<string>();
    const spy = (l: RawLogV1_1): RawLogV1_1 => {
      const events = l.events;
      return Object.defineProperty({ ...l }, "events", {
        get: () => {
          touched.add(l.logId);
          return events;
        },
      });
    };
    const err = log("ERR", "the", uniform("tje"));
    const clean = log("CLEAN", "the", uniform("the", 80));
    expect(
      extractCutsceneClip([err, clean], "th", null, { maxLogsToScan: 1 })
        ?.bestComparison,
    ).toBeNull();
    expect(
      extractCutsceneClip([clean], "th", null, { maxLogsToScan: 0 }),
    ).toBeNull();
    const logs = ["A", "B", "C", "D"].map((id) =>
      spy({ ...(id === "A" ? err : clean), logId: id }),
    );
    expect(extractCutsceneClip(logs, "th", null)?.sourceLogId).toBe("A");
    expect([...touched].sort()).toEqual(["A", "B"]);
  });

  it("falls back to the cleanest roll of the same kind when no clean rep exists", () => {
    const roll = log(
      "ROLL",
      "an",
      timed("an", [
        [0, 90],
        [40, 60],
      ]),
    );
    const err = log("ERR", "the", uniform("tje"));
    const clip = extractCutsceneClip([err, roll], "th", null);
    expect(clip?.bestComparison).toMatchObject({
      label: "Your cleanest roll",
      sourceLogId: "ROLL",
      word: "an",
    });
  });

  it("extracts any clicked word for TraceInspector", () => {
    const l = log("W", "the cat", uniform("the cat"));
    const clip = extractWordCutsceneClip(l, 1, null);
    expect(clip).toMatchObject({ word: "cat", feature: "cat", startMs: 400 });
    expect(clip?.events.map((e) => e.key)).toEqual(["c", "a", "t"]);
    expect(clip?.events.map((e) => e.tRelMs)).toEqual([0, 100, 200]);
    expect(extractWordCutsceneClip(l, 5, null)).toBeNull();
  });
});

it("toIsoWeekKey sanity for fixtures", () => {
  expect(toIsoWeekKey(Date.UTC(2026, 10, 30))).toBe("2026-W49");
});
