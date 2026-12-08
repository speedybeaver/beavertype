import { describe, expect, it } from "vitest";
import {
  accumulate,
  align,
  attribute,
  buildEmpiricalFingerGraph,
  buildWordlistIndex,
  createWordPicker,
  DEFAULT_ADAPTIVE_POLICY,
  evaluateCnsFatigue,
  evaluateGoldilocks,
  evaluateInsightTrigger,
  evaluateMilestones,
  getCoolingDownTargets,
  INITIAL_ADAPTIVE_SESSION,
  resolveSession,
  selectTargets,
  SPACE_TOKEN,
  updateTargetEfficacy,
  type AdaptiveRunRecord,
  type AlignedKeystroke,
  type AlignedLog,
  type BottleneckItem,
  type ChunkBucketStats,
  type CodePairBucketStats,
  type EmpiricalFingerGraph,
  type InsightGateState,
  type MilestoneBaseline,
  type OverallDiagnostics,
  type TargetEfficacyState,
  type TransitionBucketStats,
  type WindowedStats,
} from "../src/index";
import { makeTestLog } from "./fixtures";

const H = 60 * 60 * 1000;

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

const repeat = <T>(n: number, f: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => f(i));

const BASE_LOG = align(makeTestLog());
const META = Object.values(accumulate(BASE_LOG).weeks)[0]?.meta;

function transitionStats(
  n: number,
  meanIki: number,
  errs = 0,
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
    errs,
    nTrans: 0,
    nOmit: 0,
    errRecoveryMs: 0,
    errRecoveryN: 0,
    isWordBoundary: false,
  };
}

function statsOf(
  transitions: Record<string, TransitionBucketStats>,
  chunks: Record<string, ChunkBucketStats>,
): WindowedStats {
  if (META === undefined) throw new Error("no meta");
  return {
    v: "1.1",
    weeks: {
      "2026-W10": { week: "2026-W10", meta: META, transitions, chunks },
    },
  };
}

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

function diagnostics(
  bottlenecks: BottleneckItem[],
  trimmedWpm: number | null = 100,
): OverallDiagnostics {
  return {
    completedTests: 50,
    abortedTests: 0,
    totalKeystrokes: 0,
    totalTransitions: 0,
    overallRolloverRatio: null,
    meanFlightMs: null,
    medianWpm: null,
    trimmedWpm,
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

describe("Bug A: error-aware chunks + reserved chunk slots", () => {
  // 60 low-error bigrams of varied speed, plus the constituents of ern / ile
  const LETTERS = "abcdghkmpstwy";
  const bigrams: Record<string, TransitionBucketStats> = {};
  let k = 0;
  for (const a of LETTERS) {
    for (const b of LETTERS) {
      if (a === b || k >= 60) continue;
      bigrams[a + b] = transitionStats(100, 80 + (k % 12) * 10, 5);
      k += 1;
    }
  }
  for (const t of ["er", "rn", "il", "le"]) {
    bigrams[t] = transitionStats(100, 100, 5);
  }
  // clean reps exactly as fast as their bigrams: superAdditiveMs = 0
  const errChunk = (n: number, errs: number): ChunkBucketStats => ({
    n,
    cleanN: n - errs,
    sumDurationMs: (n - errs) * 200,
    errs,
    errRecoveryMs: 0,
    errRecoveryN: 0,
    unrecoveredErrs: errs,
  });
  const stats = statsOf(bigrams, {
    ern: errChunk(40, 22), // 55%
    ile: errChunk(40, 19), // 47.5%
  });

  it("prices excess chunk errors over P(ab or bc errs) at the imputed recovery", () => {
    const diag = attribute(stats);
    expect(Object.keys(bigrams).length).toBeGreaterThan(50);
    const ern = diag.bottlenecks.find((b) => b.transition === "ern");
    const ile = diag.bottlenecks.find((b) => b.transition === "ile");
    expect(ern).toBeDefined();
    expect(ile).toBeDefined();
    // 0.55 - (1 - 0.95 * 0.95) = 0.4525
    expect(ern?.excessErrorRate).toBeCloseTo(0.4525, 4);
    expect(ern?.superAdditiveMs).toBe(0);
    expect(ern?.estimatedWpmGain).toBeGreaterThan(0);
    // error-heavy chunks outrank the median bigram
    const bigramGains = diag.bottlenecks
      .filter((b) => b.featureKind !== "chunk")
      .map((b) => b.estimatedWpmGain)
      .sort((a, b) => a - b);
    const median = bigramGains[Math.floor(bigramGains.length / 2)] ?? 0;
    expect(ern?.estimatedWpmGain ?? 0).toBeGreaterThan(median);
    expect(diag.bottlenecks.length).toBe(50);
  });

  it("reserves chunk slots so bigrams never crowd chunks out of `limit`", () => {
    const diag = attribute(stats, undefined, { limit: 4 });
    expect(diag.bottlenecks).toHaveLength(4);
    expect(
      diag.bottlenecks.filter((b) => b.featureKind === "chunk").length,
    ).toBeGreaterThanOrEqual(1);
    // merged list stays sorted by gain
    const gains = diag.bottlenecks.map((b) => b.estimatedWpmGain);
    expect(gains).toEqual([...gains].sort((a, b) => b - a));
  });

  it("still drops chunks that neither slow down nor err beyond their bigrams", () => {
    const diag = attribute(
      statsOf(bigrams, { ern: errChunk(40, 4) }), // 10% ≈ expected 9.75%
    );
    const ern = diag.bottlenecks.find((b) => b.transition === "ern");
    if (ern !== undefined) expect(ern.estimatedWpmGain).toBeLessThan(0.05);
  });
});

describe("Bug A: high-error small-pool targets", () => {
  const filler = repeat(
    40,
    (i) => `w${String.fromCharCode(97 + (i % 26))}${"x".repeat(i % 5)}th`,
  );
  const words = [
    "could",
    "would",
    "should",
    ...filler,
    "the",
    "then",
    "them",
    "they",
    "he",
    "hen",
    "her",
    "here",
  ];
  const index = buildWordlistIndex(words);

  it("lets a confident >= 15% error feature use a 3-word pool", () => {
    expect(index.poolSize.get("ul")).toBe(3);
    const pick = (errorRate: number): string[] => {
      const d = diagnostics([
        bottleneck("ul", { errorRate, estimatedWpmGain: 5 }),
        bottleneck("th"),
        bottleneck("he"),
      ]);
      return selectTargets(d, index, { rng: seeded(1) }).map(
        (t) => t.transition,
      );
    };
    expect(pick(0.37)).toContain("ul");
    expect(pick(0.05)).not.toContain("ul");
    // low-confidence never unlocks the relaxed floor
    const low = diagnostics([
      bottleneck("ul", { errorRate: 0.37, confidence: "low" }),
      bottleneck("th"),
      bottleneck("he"),
    ]);
    expect(
      selectTargets(low, index, { rng: seeded(1) }).map((t) => t.transition),
    ).not.toContain("ul");
  });

  it("createWordPicker handles a 3-word pool with anti-repeat fallback", () => {
    const picker = createWordPicker({
      index,
      p: 1,
      targets: [{ transition: "ul", weight: 1 }],
      rng: seeded(7),
    });
    const text = picker.pickText(500);
    expect(text).toHaveLength(500);
    for (const w of text) expect(words).toContain(w);
    expect(text.filter((w) => w.includes("ul")).length).toBeGreaterThan(0);
  });
});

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

describe("Bug B: conflict-constrained finger cliques", () => {
  const both = (
    a: string,
    b: string,
    p: CodePairBucketStats,
  ): Record<string, CodePairBucketStats> => ({
    [`Key${a}->Key${b}`]: p,
    [`Key${b}->Key${a}`]: p,
  });
  const graph = buildEmpiricalFingerGraph({
    ...both("C", "D", pair(0, 10, 40)),
    ...both("D", "F", pair(0, 10, 40)),
    ...both("F", "G", pair(0, 10, 40)),
    ...both("F", "R", pair(0, 10, 40)),
    ...both("R", "T", pair(0, 10, 40)),
    ...both("G", "T", pair(0, 10, 40)),
    // weak bridge: R->S pRoll (1+1)/(11+2) = 0.15
    "KeyR->KeyS": pair(1, 11, 35),
    // S rolls freely with F / G / T
    ...both("S", "F", pair(7, 10, -15)),
    ...both("S", "G", pair(7, 10, -15)),
    ...both("S", "T", pair(7, 10, -15)),
    ...both("B", "M", pair(0, 10, 40)),
    ...both("I", "K", pair(0, 10, 40)),
    ...both("L", "O", pair(0, 10, 40)),
    "KeyD->KeyE": pair(0, 10, 40),
    "KeyE->KeyD": pair(5, 10, -20),
    "KeyO->KeyI": pair(0, 10, 40),
    "KeyI->KeyO": pair(10, 10, -30),
  });

  it("never chains S into [C, D, F, G, R, T] across its proven rolls", () => {
    expect(graph.cliques.map((c) => c.id)).toEqual([
      "KeyB+KeyM",
      "KeyC+KeyD+KeyF+KeyG+KeyR+KeyT",
      "KeyI+KeyK",
      "KeyL+KeyO",
    ]);
    expect(graph.keyToClique["KeyS"]).toBeUndefined();
    const rs = graph.collisions.find(
      (c) => c.fromCode === "KeyR" && c.toCode === "KeyS",
    );
    expect(rs?.cliqueId).toBeNull();
  });

  it("keeps D->E and O->I as directional collisions", () => {
    expect(
      graph.directionalCollisions.map((d) => `${d.fromCode}->${d.toCode}`),
    ).toEqual(["KeyD->KeyE", "KeyO->KeyI"]);
    expect(graph.keyToClique["KeyE"]).toBeUndefined();
  });
});

const run = (
  kind: AdaptiveRunRecord["kind"],
  aborted: boolean,
  accuracy: number | null = 0.97,
  meanIkiMs: number | null = 100,
): AdaptiveRunRecord => ({ kind, aborted, accuracy, meanIkiMs });

describe("Bug C: session-relative CNS fatigue", () => {
  it("never fires on a steady 60-run peak-hunting session", () => {
    // 30% aborts, 5% errors: high but flat -> not fatigue
    const steady = repeat(60, (i) => run("adaptive", i % 10 < 3, 0.95));
    expect(evaluateCnsFatigue(steady)).toEqual({
      fatigued: false,
      reason: null,
    });
    // a flat 12% error session with a long final abort streak is still flat
    const flatHigh = [
      ...repeat(48, () => run("adaptive", false, 0.88)),
      ...repeat(12, () => run("adaptive", true)),
    ];
    expect(evaluateCnsFatigue(flatHigh).fatigued).toBe(false);
  });

  it("needs >= 25 session runs", () => {
    const runs = [
      ...repeat(10, () => run("adaptive", false, 0.97)),
      ...repeat(14, (i) => run("adaptive", i % 2 === 0, 0.88, 130)),
    ];
    expect(evaluateCnsFatigue(runs).fatigued).toBe(false);
  });

  it("fires on +4pp errors (>= 10%) with an abort spike or a slowdown", () => {
    const early = repeat(10, () => run("adaptive", false, 0.96));
    const aborts = [
      ...early,
      ...repeat(15, (i) => run("adaptive", i % 3 === 0, 0.89)),
    ];
    expect(evaluateCnsFatigue(aborts).reason).toBe("abort_rate");
    const slow = [
      ...early,
      ...repeat(15, () => run("adaptive", false, 0.89, 120)),
    ];
    expect(evaluateCnsFatigue(slow).reason).toBe("slowdown_with_errors");
    const streak = [
      ...early,
      ...repeat(13, () => run("adaptive", false, 0.89)),
      ...repeat(12, () => run("adaptive", true)),
    ];
    expect(evaluateCnsFatigue(streak).reason).toBe("abort_streak");
    // errors alone (no abort jump, no slowdown) never fire
    const errorsOnly = [
      ...early,
      ...repeat(15, () => run("adaptive", false, 0.89)),
    ];
    expect(evaluateCnsFatigue(errorsOnly).fatigued).toBe(false);
    // +4pp but still under 10% errors never fires
    const lowAbs = [
      ...repeat(10, () => run("adaptive", false, 0.99)),
      ...repeat(15, (i) => run("adaptive", i % 3 === 0, 0.94, 130)),
    ];
    expect(evaluateCnsFatigue(lowAbs).fatigued).toBe(false);
  });
});

describe("Bug C: Goldilocks", () => {
  it("fires on < 0.96 accuracy, >= +0.15 abort delta, or a 10-run abort streak", () => {
    expect(
      evaluateGoldilocks(repeat(5, () => run("adaptive", false, 0.95))).reason,
    ).toBe("low_accuracy");
    // probe 2/8 = 0.25, adaptive 6/15 = 0.40 -> delta exactly 0.15
    const delta = evaluateGoldilocks([
      ...repeat(8, (i) => run("probe", i < 2)),
      ...repeat(15, (i) => run("adaptive", i % 5 < 2)),
    ]);
    expect(delta).toMatchObject({ reason: "abort_delta", effectiveP: 0.2 });
    expect(
      evaluateGoldilocks(repeat(10, () => run("adaptive", true))).reason,
    ).toBe("abort_streak");
  });

  it("is not overridden by false-positive CNS fatigue on steady sessions", () => {
    const words = repeat(600, (i) => `w${i.toString(36)}eetete`);
    const index = buildWordlistIndex(words);
    const d = diagnostics(["ee", "et", "te"].map((t) => bottleneck(t)));
    const steady = repeat(60, (i) => run("adaptive", i % 10 < 3, 0.97));
    const lowAcc = repeat(5, () => run("adaptive", false, 0.9));
    let seen = 0;
    for (let s = 0; s < 30; s += 1) {
      const input = {
        goalKey: "g",
        now: 0,
        diagnostics: d,
        index,
        rng: seeded(s),
        sessionRuns: steady,
      };
      const healthy = resolveSession(INITIAL_ADAPTIVE_SESSION, input).lock;
      const backed = resolveSession(INITIAL_ADAPTIVE_SESSION, {
        ...input,
        rng: seeded(s),
        recentRuns: lowAcc,
      }).lock;
      if (healthy.kind === "adaptive") {
        seen += 1;
        expect(healthy.p).toBe(0.35);
        expect(backed.p).toBe(0.2);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("Bug D: earned milestone baselines + realized WPM", () => {
  it("never snapshots rawN < 10 / low-confidence noise (no fake +19 WPM spikes)", () => {
    const noisy = diagnostics([
      bottleneck("et", { rawN: 2, confidence: "low", effectiveCostMs: 400 }),
      bottleneck(`t${SPACE_TOKEN}`, {
        rawN: 8,
        confidence: "medium",
        effectiveCostMs: 380,
      }),
    ]);
    const first = evaluateMilestones(noisy, {}, 0, 0);
    expect(first.nextBaseline).toEqual({});
    // later, same features are now well sampled and "faster": snapshot only
    const later = diagnostics([
      bottleneck("et", {
        rawN: 30,
        effectiveCostMs: 120,
        frequencyShare: 0.05,
      }),
      bottleneck(`t${SPACE_TOKEN}`, {
        rawN: 30,
        effectiveCostMs: 110,
        frequencyShare: 0.05,
      }),
    ]);
    const second = evaluateMilestones(later, first.nextBaseline, 7 * H, 0);
    expect(second.milestone).toBeNull();
    expect(second.nextBaseline["et"]?.rawN).toBe(30);
    // legacy rawN = 2 entries are replaced, never compared against
    const legacy: MilestoneBaseline = {
      et: {
        effectiveCostMs: 400,
        estimatedWpmGain: 20,
        rawN: 2,
        capturedAt: 0,
      },
    };
    const r = evaluateMilestones(later, legacy, 7 * H, 0);
    expect(r.milestone).toBeNull();
    expect(r.nextBaseline["et"]).toMatchObject({
      effectiveCostMs: 120,
      rawN: 30,
      capturedAt: 7 * H,
    });
  });

  it("fires a genuine er 110ms -> 74ms breakthrough with freqShare * Δcost WPM and error delta", () => {
    const baseline: MilestoneBaseline = {
      er: {
        effectiveCostMs: 110,
        estimatedWpmGain: 1.2,
        rawN: 40,
        capturedAt: 0,
        errorRate: 0.093,
        freqShare: 0.0182,
      },
    };
    const d = diagnostics([
      bottleneck("er", {
        rawN: 80,
        effectiveCostMs: 74,
        errorRate: 0.035,
        frequencyShare: 0.0182,
        // global ceiling drift: estimatedWpmGain barely moved
        estimatedWpmGain: 1.1,
      }),
    ]);
    expect(evaluateMilestones(d, baseline, 5 * H, 0).milestone).toBeNull();
    const r = evaluateMilestones(d, baseline, 7 * H, 0);
    expect(r.milestone).toMatchObject({
      transition: "er",
      previousCostMs: 110,
      currentCostMs: 74,
      previousErrorRate: 0.093,
      currentErrorRate: 0.035,
      sinceMs: 7 * H,
    });
    expect(r.milestone?.costDropRatio).toBeCloseTo(36 / 110);
    expect(r.milestone?.wpmGain).toBeCloseTo(
      12_000 / (120 - 0.0182 * 36) - 100,
    );
    expect(r.milestone?.wpmGain).toBeGreaterThan(0.25);
    expect(r.milestone?.wpmGain).toBeLessThan(1);
  });

  it("uses the Draft 3 milestone defaults", () => {
    expect(DEFAULT_ADAPTIVE_POLICY).toMatchObject({
      policyVersion: "d3.0",
      minGoalWpmGain: 0.25,
      minCostDropRatio: 0.12,
      minCrossSessionMs: 6 * H,
      maxMilestonesPerSession: 1,
    });
  });
});

describe("TargetEfficacyState bandit cooldown", () => {
  const diagWith = (cost: number, errorRate: number): OverallDiagnostics =>
    diagnostics([bottleneck("ld", { effectiveCostMs: cost, errorRate })]);

  it("cools a worsening target for 24h after 15 runs, excludes it, then resets", () => {
    let state: TargetEfficacyState = {};
    state = updateTargetEfficacy(state, ["ld"], diagWith(200, 0.198), 0);
    expect(state["ld"]).toMatchObject({
      targetedRuns: 1,
      baselineCostMs: 200,
      baselineErrorRate: 0.198,
      status: "active",
    });
    for (let i = 2; i <= 14; i += 1) {
      state = updateTargetEfficacy(state, ["ld"], diagWith(205, 0.276), i);
    }
    expect(state["ld"]?.status).toBe("active");
    state = updateTargetEfficacy(state, ["ld"], diagWith(205, 0.276), 15);
    expect(state["ld"]).toMatchObject({
      targetedRuns: 15,
      status: "cooling_down",
      cooldownUntilMs: 15 + 24 * H,
    });
    expect(getCoolingDownTargets(state, 20)).toEqual(new Set(["ld"]));

    // excluded from fresh locks while cooling down
    const words = repeat(100, (i) => `w${i.toString(36)}ldeetete`);
    const index = buildWordlistIndex(words);
    const d = diagnostics([
      bottleneck("ld", { estimatedWpmGain: 50 }),
      ...["ee", "et", "te"].map((t) => bottleneck(t)),
    ]);
    for (let s = 0; s < 30; s += 1) {
      const { lock } = resolveSession(INITIAL_ADAPTIVE_SESSION, {
        goalKey: "g",
        now: 20,
        diagnostics: d,
        index,
        rng: seeded(s),
        targetEfficacy: state,
      });
      expect(lock.targets.map((t) => t.transition)).not.toContain("ld");
    }

    // a targeted run during cooldown doesn't count
    expect(
      updateTargetEfficacy(state, ["ld"], diagWith(205, 0.276), 100)["ld"],
    ).toEqual(state["ld"]);
    // after 24h: expired and reset with a fresh baseline
    const after = 15 + 24 * H;
    expect(getCoolingDownTargets(state, after).size).toBe(0);
    state = updateTargetEfficacy(state, ["ld"], diagWith(190, 0.2), after);
    expect(state["ld"]).toMatchObject({
      targetedRuns: 1,
      baselineCostMs: 190,
      status: "active",
      cooldownUntilMs: null,
    });
  });

  it("cools an error-rate regression and a 40-run stagnant target, never an improving one", () => {
    let errs: TargetEfficacyState = {};
    errs = updateTargetEfficacy(errs, ["ld"], diagWith(200, 0.1), 0);
    for (let i = 2; i <= 15; i += 1) {
      errs = updateTargetEfficacy(errs, ["ld"], diagWith(195, 0.14), i);
    }
    expect(errs["ld"]?.status).toBe("cooling_down");

    let flat: TargetEfficacyState = {};
    let good: TargetEfficacyState = {};
    flat = updateTargetEfficacy(flat, ["ld"], diagWith(200, 0.1), 0);
    good = updateTargetEfficacy(good, ["ld"], diagWith(200, 0.1), 0);
    for (let i = 2; i <= 39; i += 1) {
      flat = updateTargetEfficacy(flat, ["ld"], diagWith(198, 0.1), i);
      good = updateTargetEfficacy(good, ["ld"], diagWith(150, 0.05), i);
    }
    expect(flat["ld"]?.status).toBe("active");
    flat = updateTargetEfficacy(flat, ["ld"], diagWith(198, 0.1), 40);
    expect(flat["ld"]?.status).toBe("cooling_down");
    good = updateTargetEfficacy(good, ["ld"], diagWith(150, 0.05), 40);
    expect(good["ld"]?.status).toBe("active");
  });

  it("waits for a non-low-confidence row before snapshotting the baseline", () => {
    const low = diagnostics([
      bottleneck("ld", { confidence: "low", effectiveCostMs: 400 }),
    ]);
    let state = updateTargetEfficacy({}, ["ld"], low, 0);
    expect(state["ld"]?.baselineCostMs).toBe(0);
    state = updateTargetEfficacy(state, ["ld"], diagWith(200, 0.1), 1);
    expect(state["ld"]).toMatchObject({ targetedRuns: 2, baselineCostMs: 200 });
  });
});

describe("evaluateInsightTrigger", () => {
  const KS = BASE_LOG.trace[0];
  if (KS === undefined) throw new Error("no keystroke");
  const slip = (
    wordIndex: number,
    transition: string,
    overrides: Partial<AlignedKeystroke> = {},
  ): AlignedKeystroke => ({
    ...KS,
    wordIndex,
    transition,
    error: "transpose",
    transposeCause: "b_early",
    ...overrides,
  });
  const logOf = (
    id: string,
    target: string,
    trace: AlignedKeystroke[],
    aborted = false,
  ): AlignedLog => ({ ...BASE_LOG, logId: id, target, trace, aborted });
  // "should" slips in three separate runs
  const logs = [
    logOf("a", "we should go", [slip(1, "ld")]),
    logOf("b", "should we", [slip(0, "ld")]),
    logOf("c", "you should", [slip(1, "ld")]),
  ];
  const gate: InsightGateState = {
    pauseEnabled: true,
    lastShownAt: null,
    shownThisSession: 0,
    dismissedFeatures: {},
  };
  const graph: EmpiricalFingerGraph = {
    collisions: [],
    cliques: [],
    keyToClique: {},
    directionalCollisions: [
      {
        fromCode: "KeyD",
        toCode: "KeyE",
        forwardRolloverRatio: 0,
        forwardFlightMs: 40,
        reverseRolloverRatio: 0.51,
        reverseFlightMs: -20,
        confidence: "high",
        estimatedWpmTax: 0.4,
      },
    ],
  };
  const input = {
    now: 100 * H,
    isPersonalBest: false,
    isHotStreak: false,
    recentSessionLogs: logs,
    fingerGraph: graph,
    gateState: gate,
  };

  it("fires session_repeat_error first on >= 3 slips on one word", () => {
    expect(evaluateInsightTrigger(input)).toEqual({
      kind: "session_repeat_error",
      feature: "ld",
      headline: `"should" — 'd' fired early on l→d`,
      detail: expect.stringContaining("3 slips"),
      word: "should",
      sourceLogId: "c",
    });
    expect(
      evaluateInsightTrigger({ ...input, recentSessionLogs: logs.slice(0, 2) })
        ?.kind,
    ).toBe("directional_collision");
  });

  it("counts aborts on a word as slips", () => {
    const aborted = [
      ...logs.slice(0, 2),
      logOf("d", "you should", [{ ...KS, wordIndex: 1, error: null }], true),
    ];
    expect(
      evaluateInsightTrigger({ ...input, recentSessionLogs: aborted })?.word,
    ).toBe("should");
  });

  it("falls back to a high-confidence directional collision", () => {
    const r = evaluateInsightTrigger({ ...input, recentSessionLogs: [] });
    expect(r).toMatchObject({
      kind: "directional_collision",
      feature: "KeyD->KeyE",
    });
    expect(r?.headline).toContain("D→E");
    const weak = {
      ...graph,
      directionalCollisions: graph.directionalCollisions.map((d) => ({
        ...d,
        estimatedWpmTax: 0.2,
      })),
    };
    expect(
      evaluateInsightTrigger({
        ...input,
        recentSessionLogs: [],
        fingerGraph: weak,
      }),
    ).toBeNull();
  });

  it("respects every rarity / anti-tilt gate", () => {
    const blocked = [
      { gateState: { ...gate, pauseEnabled: false } },
      { isPersonalBest: true },
      { isHotStreak: true },
      { gateState: { ...gate, lastShownAt: 100 * H - 14 * 60 * 1000 } },
      { gateState: { ...gate, shownThisSession: 2 } },
    ];
    for (const o of blocked) {
      expect(evaluateInsightTrigger({ ...input, ...o })).toBeNull();
    }
    expect(
      evaluateInsightTrigger({
        ...input,
        gateState: { ...gate, lastShownAt: 100 * H - 16 * 60 * 1000 },
      }),
    ).not.toBeNull();
    // dismissed features are skipped for 30 days
    const dismissed = {
      ...gate,
      dismissedFeatures: { ld: 90 * H, "KeyD->KeyE": 90 * H },
    };
    expect(
      evaluateInsightTrigger({ ...input, gateState: dismissed }),
    ).toBeNull();
    expect(
      evaluateInsightTrigger({
        ...input,
        now: 90 * H + 31 * 24 * H,
        gateState: dismissed,
      })?.feature,
    ).toBe("ld");
  });
});
