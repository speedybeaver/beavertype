import { describe, expect, it } from "vitest";
import {
  accumulate,
  advancePractice,
  align,
  buildEmpiricalFingerGraph,
  buildPersonalFingerModel,
  canPrescribeAltFinger,
  captureBaseline,
  collapseWindowedStats,
  computeDoubleLetterFloorMs,
  computeHonestSpeedBanked,
  exhibitsRollover,
  isCleanLockComplete,
  passesBurstChain,
  passesCleanLockRamp,
  passesRollExperiment,
  planSessionColdCheck,
  queueSkill,
  recordColdReps,
  routeRecipe,
  stepBurstStaircase,
  type CodePairBucketStats,
  type ColdObservation,
  type PersonalFingerModel,
  type PersonalFingerModelInput,
  type SkillCandidate,
  type SkillTrackEntry,
} from "../src/index";
import { makeTestLog, typeEvents } from "./fixtures";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 0, 5, 15);

function pair(
  n: number,
  rolloverCount: number,
  meanFlightMs: number,
): CodePairBucketStats {
  return {
    n,
    rolloverCount,
    rolloverN: n,
    sumFlightMs: meanFlightMs * n,
    flightN: n,
  };
}

/** Seeded mulberry32. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("double-letter flight floor F_0", () => {
  it("is extracted from same-key pairs of real logs", () => {
    // 100 ms steps, 40 ms holds -> every gap is 60 ms
    const target = "ll ee ss oo ll ll ll ll";
    const log = makeTestLog({ target, events: typeEvents(target, 100, 40) });
    const { codePairs } = collapseWindowedStats(accumulate(align(log)));
    expect(codePairs["KeyL->KeyL"]).toMatchObject({ n: 5, flightN: 5 });
    expect(codePairs["KeyE->KeyE"]?.n).toBe(1);
    expect(computeDoubleLetterFloorMs(codePairs)).toBeCloseTo(60);
  });

  it("is the sample-weighted median, ignoring thin, negative and mixed pairs", () => {
    expect(
      computeDoubleLetterFloorMs({
        "KeyL->KeyL": pair(30, 0, 70),
        "KeyE->KeyE": pair(10, 0, 50),
        "KeyS->KeyS": pair(10, 0, 90),
        "KeyO->KeyO": pair(4, 0, 5),
        "KeyT->KeyT": pair(99, 0, -20),
        "KeyD->KeyE": pair(500, 0, 10),
      }),
    ).toBe(70);
    expect(
      computeDoubleLetterFloorMs({
        "KeyL->KeyL": pair(10, 0, 60),
        "KeyE->KeyE": pair(10, 0, 80),
      }),
    ).toBe(70);
    expect(
      computeDoubleLetterFloorMs({ "KeyL->KeyL": pair(4, 0, 60) }),
    ).toBeNull();
    expect(computeDoubleLetterFloorMs({})).toBeNull();
  });

  it("never reaches finger cliques, collisions, taxes or the rollover gate", () => {
    const base = {
      "KeyE->KeyD": pair(20, 0, 80),
      "KeyA->KeyS": pair(30, 20, -10),
      "KeyO->KeyL": pair(20, 0, 70),
    };
    const doubles = {
      "KeyL->KeyL": pair(400, 0, 90),
      "KeyE->KeyE": pair(400, 0, 90),
    };
    const options = { diagnostics: { trimmedWpm: 100 } };
    const graph = buildEmpiricalFingerGraph({ ...base, ...doubles }, options);
    expect(graph).toEqual(buildEmpiricalFingerGraph(base, options));
    expect(graph.cliques.map((c) => c.id)).toEqual(["KeyD+KeyE", "KeyL+KeyO"]);
    expect(exhibitsRollover({ ...base, ...doubles })).toBe(true);
    expect(exhibitsRollover(doubles)).toBe(false);
  });
});

describe("PersonalFingerModel fm1.0", () => {
  const build = (
    codePairs: PersonalFingerModelInput["codePairs"],
    extra: Partial<PersonalFingerModelInput> = {},
  ): PersonalFingerModel =>
    buildPersonalFingerModel({
      codePairs,
      userExhibitsRollover: exhibitsRollover(codePairs),
      ...extra,
    });

  /** Neighbouring textbook fingers rolling freely, plus an F_0 of 60 ms. */
  const rolls = {
    "KeyL->KeyL": pair(20, 0, 60),
    "KeyA->KeyS": pair(40, 26, -15),
    "KeyS->KeyD": pair(40, 26, -15),
    "KeyD->KeyF": pair(40, 26, -15),
    "KeyW->KeyE": pair(40, 26, -15),
    "KeyE->KeyR": pair(40, 26, -15),
    "KeyA->KeyF": pair(40, 26, -15),
    "KeyI->KeyO": pair(40, 26, -15),
    "KeyJ->KeyK": pair(40, 26, -15),
    "KeyK->KeyL": pair(40, 26, -15),
  };

  it("falls back to textbook fingers at low confidence without evidence", () => {
    const model = build({});
    expect(model.version).toBe("fm1.0");
    expect(model.doubleLetterFloorMs).toBeNull();
    const fingers = Object.fromEntries(
      Object.entries(model.keys).map(([code, k]) => [code, k.finger]),
    );
    expect(fingers).toMatchObject({
      KeyQ: "L5",
      KeyX: "L4",
      KeyE: "L3",
      KeyB: "L2",
      KeyY: "R2",
      KeyI: "R3",
      KeyO: "R4",
      KeyP: "R5",
    });
    for (const k of Object.values(model.keys)) {
      expect(k.source).toBe("prior");
      expect(k.confidence).toBeLessThanOrEqual(0.5);
    }
  });

  it("gains confidence from rolls and from collisions near F_0 + travel", () => {
    const model = build({
      ...rolls,
      "KeyE->KeyD": pair(40, 0, 78),
      "KeyD->KeyE": pair(40, 0, 78),
    });
    expect(model.doubleLetterFloorMs).toBe(60);
    expect(model.keys["KeyE"]).toMatchObject({
      finger: "L3",
      source: "factor_graph",
    });
    expect(model.keys["KeyD"]?.finger).toBe("L3");
    expect(canPrescribeAltFinger(model, "KeyE", "KeyD")).toBe(true);
    expect(model.contextOverrides).toEqual({});
  });

  it("moves a key off its textbook finger when rolls rule that finger out", () => {
    // C rolls with both D and E in both directions: not the middle finger
    const model = build({
      ...rolls,
      "KeyC->KeyD": pair(60, 40, -15),
      "KeyD->KeyC": pair(60, 40, -15),
      "KeyC->KeyE": pair(60, 40, -15),
      "KeyE->KeyC": pair(60, 40, -15),
    });
    expect(model.keys["KeyC"]).toMatchObject({
      finger: "L2",
      source: "factor_graph",
    });
    expect(model.keys["KeyD"]?.finger).toBe("L3");
    expect(model.keys["KeyE"]?.finger).toBe("L3");
  });

  it("keeps one-way alt-fingering (E->D rolls, D->E collides) out of the base map", () => {
    const oneWay = {
      ...rolls,
      "KeyE->KeyD": pair(40, 28, -20),
      "KeyD->KeyE": pair(40, 0, 78),
    };
    const model = build(oneWay);
    expect(model.keys).toEqual(build(rolls).keys);
    expect(model.keys["KeyD"]?.finger).toBe("L3");
    expect(Object.keys(model.contextOverrides)).toEqual(["KeyE->KeyD"]);
    const override = model.contextOverrides["KeyE->KeyD"];
    expect(override).toMatchObject({ toFinger: "L2", source: "factor_graph" });
    // timing alone can't tell whether E or D left its finger, so nothing is prescribed...
    expect(override?.confidence).toBeLessThan(0.75);
    expect(canPrescribeAltFinger(model, "KeyE", "KeyD")).toBe(false);
    expect(canPrescribeAltFinger(model, "KeyD", "KeyE")).toBe(false);
    // ...until the user pins E
    const pinned = build(oneWay, { userOverrides: { KeyE: "L3" } });
    expect(
      pinned.contextOverrides["KeyE->KeyD"]?.confidence,
    ).toBeGreaterThanOrEqual(0.75);

    const mirrored = build({
      ...rolls,
      "KeyD->KeyE": pair(40, 28, -20),
      "KeyE->KeyD": pair(40, 0, 78),
    });
    expect(mirrored.contextOverrides).toMatchObject({
      "KeyD->KeyE": { toFinger: "L4" },
    });
    expect(Object.keys(mirrored.contextOverrides)).toHaveLength(1);
  });

  it("lets a user pin crossed alt-fingers without breaking the neighbours", () => {
    // E on the index, R on the middle, rolled anyway
    const model = build(rolls, { userOverrides: { KeyE: "L2", KeyR: "L3" } });
    expect(model.keys["KeyE"]).toEqual({
      finger: "L2",
      confidence: 1,
      source: "user_fixed",
    });
    expect(model.keys["KeyR"]).toMatchObject({ finger: "L3", confidence: 1 });
    const free = build(rolls);
    for (const code of ["KeyA", "KeyS", "KeyD", "KeyF", "KeyW", "KeyJ"]) {
      expect(model.keys[code]?.finger).toBe(free.keys[code]?.finger);
    }
  });

  it("propagates pins to neighbours", () => {
    const cv = { ...rolls, "KeyC->KeyV": pair(60, 40, -15) };
    expect(build(cv).keys["KeyC"]?.finger).toBe("L3");
    // V pinned to the middle finger pushes the C it rolls with off that finger
    const model = build(cv, { userOverrides: { KeyV: "L3" } });
    expect(model.keys["KeyC"]?.finger).not.toBe("L3");
  });

  it("supports cross-hand, thumb, off-map and per-context pins", () => {
    const model = build(rolls, {
      userOverrides: { KeyB: "R2", Space: "L1", IntlRo: "R5" },
      contextUserOverrides: { "KeyD->KeyE": "L4" },
    });
    expect(model.keys["KeyB"]?.finger).toBe("R2");
    expect(model.keys["Space"]?.finger).toBe("L1");
    expect(model.keys["IntlRo"]?.confidence).toBe(1);
    expect(model.contextOverrides["KeyD->KeyE"]).toEqual({
      toFinger: "L4",
      confidence: 1,
      source: "user_fixed",
    });
  });

  it("stays unsure for typists who don't roll, except about pinned keys", () => {
    const slow = {
      "KeyE->KeyD": pair(80, 0, 78),
      "KeyD->KeyE": pair(80, 0, 78),
      "KeyA->KeyS": pair(80, 1, 80),
    };
    expect(exhibitsRollover(slow)).toBe(false);
    const model = build(slow, { userOverrides: { KeyS: "L4" } });
    for (const [code, k] of Object.entries(model.keys)) {
      if (code === "KeyS") expect(k.confidence).toBe(1);
      else expect(k.confidence).toBeLessThanOrEqual(0.4);
    }
    expect(canPrescribeAltFinger(model, "KeyE", "KeyD")).toBe(false);
  });

  it("never prescribes for double letters or unknown keys", () => {
    const pins = { userOverrides: { KeyL: "R4", KeyO: "R4" } } as const;
    const model = build(rolls, pins);
    expect(canPrescribeAltFinger(model, "KeyO", "KeyL")).toBe(true);
    expect(canPrescribeAltFinger(model, "KeyL", "KeyL")).toBe(false);
    expect(canPrescribeAltFinger(model, "KeyL", "F13")).toBe(false);
  });

  it("solves a dense model deterministically in < 5 ms", () => {
    const rng = makeRng(7);
    const codes = Array.from(
      "abcdefghijklmnopqrstuvwxyz",
      (c) => `Key${c.toUpperCase()}`,
    );
    const dense: Record<string, CodePairBucketStats> = {};
    for (const a of codes) {
      for (const b of codes) {
        const n = 5 + Math.floor(rng() * 60);
        dense[`${a}->${b}`] = pair(
          n,
          a === b ? 0 : Math.floor(n * rng() * 0.7),
          40 + 60 * rng(),
        );
      }
    }
    const first = build(dense);
    const times: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const start = performance.now();
      const again = build(dense);
      times.push(performance.now() - start);
      expect(again).toEqual(first);
    }
    times.sort((x, y) => x - y);
    expect(times[20]).toBeLessThan(5);
  });
});

describe("Clean Lock recipes", () => {
  it("routes causes to recipes", () => {
    const yes = { rollPossible: true };
    expect(routeRecipe("order_error", yes)).toBe("clean_lock_ramp");
    expect(routeRecipe("mechanical", yes)).toBe("roll_experiment");
    expect(routeRecipe("mechanical", { rollPossible: false })).toBe(
      "burst_chain",
    );
    expect(routeRecipe("planning", yes)).toBe("burst_chain");
    expect(routeRecipe("boundary", yes)).toBe("burst_chain");
  });

  it("clean_lock_ramp: order, a resolvable gap, and the target band", () => {
    const rep = {
      rightOrder: true,
      gapMs: 150,
      targetGapMs: 150,
      pollingQuantumMs: 8,
    };
    expect(passesCleanLockRamp(rep)).toBe(true);
    expect(passesCleanLockRamp({ ...rep, rightOrder: false })).toBe(false);
    expect(passesCleanLockRamp({ ...rep, gapMs: 225 })).toBe(true); // 0.5 * target
    expect(passesCleanLockRamp({ ...rep, gapMs: 226 })).toBe(false);
    const fast = { ...rep, targetGapMs: 40 };
    expect(passesCleanLockRamp({ ...fast, gapMs: 20 })).toBe(true);
    expect(passesCleanLockRamp({ ...fast, gapMs: 19 })).toBe(false);
    expect(
      passesCleanLockRamp({ ...fast, gapMs: 24, pollingQuantumMs: 16.7 }),
    ).toBe(false); // < 1.5 polls
    expect(
      passesCleanLockRamp({ ...fast, gapMs: 20, pollingQuantumMs: null }),
    ).toBe(true);
  });

  it("roll_experiment: overlap must exceed release lag and one poll", () => {
    const rep = { rightOrder: true, overlapMs: 5, pollingQuantumMs: 1 };
    expect(passesRollExperiment(rep)).toBe(true);
    expect(passesRollExperiment({ ...rep, overlapMs: 4.9 })).toBe(false);
    expect(passesRollExperiment({ ...rep, pollingQuantumMs: 8 })).toBe(false);
    expect(
      passesRollExperiment({ ...rep, overlapMs: 8, pollingQuantumMs: 8 }),
    ).toBe(true);
    expect(passesRollExperiment({ ...rep, rightOrder: false })).toBe(false);
  });

  it("burst_chain: 2-up/1-down staircase", () => {
    expect(
      passesBurstChain({ clean: true, durationMs: 400, targetMs: 400 }),
    ).toBe(true);
    expect(
      passesBurstChain({ clean: false, durationMs: 300, targetMs: 400 }),
    ).toBe(false);
    expect(
      passesBurstChain({ clean: true, durationMs: 401, targetMs: 400 }),
    ).toBe(false);
    let s = { targetMs: 400, streak: 0 };
    s = stepBurstStaircase(s, true);
    expect(s.targetMs).toBe(400);
    s = stepBurstStaircase(s, true);
    expect(s).toEqual({ targetMs: 388, streak: 0 });
    s = stepBurstStaircase(stepBurstStaircase(s, true), false);
    expect(s.streak).toBe(0);
    expect(s.targetMs).toBeCloseTo(399.64);
  });

  it("completes at 5 hits or 3 bursts, whichever comes first", () => {
    expect(isCleanLockComplete({ cleanHits: 4, bursts: 2 })).toBe(false);
    expect(isCleanLockComplete({ cleanHits: 5, bursts: 1 })).toBe(true);
    expect(isCleanLockComplete({ cleanHits: 0, bursts: 3 })).toBe(true);
  });
});

function candidate(
  feature: string,
  overrides: Partial<SkillCandidate> = {},
): SkillCandidate {
  return {
    feature,
    carrierWords: [`${feature}word`],
    cause: "planning",
    transitionClass: "same-hand-roll",
    effectiveCostMs: 120,
    errorRate: 0.03,
    cleanN: 60,
    ...overrides,
  };
}

const queueOptions = { now: T0, rollPossible: true };

/** Runs a queued/slipping skill through Clean Lock and Blend. */
function practise(entry: SkillTrackEntry, now: number): SkillTrackEntry {
  const started = advancePractice(entry, { type: "start" }, now);
  const locked = advancePractice(
    started,
    { type: "clean_lock", cleanHits: 5, bursts: 1 },
    now,
  );
  return advancePractice(locked, { type: "blend_done" }, now);
}

function observe(overrides: Partial<ColdObservation> = {}): ColdObservation {
  return {
    source: "cold_check",
    effectiveCostMs: 80,
    errorRate: 0.02,
    n: 12,
    frequencyShare: 0.02,
    trimmedWpm: 100,
    ...overrides,
  };
}

describe("skill track state machine", () => {
  const consolidating = (): SkillTrackEntry => {
    const [treated] = queueSkill(candidate("ld"), [], [], queueOptions);
    return practise(treated as SkillTrackEntry, T0);
  };
  const mastered = (): SkillTrackEntry =>
    [1, 2, 3].reduce(
      (s, d) => recordColdReps(s, observe(), T0 + d * DAY),
      consolidating(),
    );

  it("shrinks baselines with a 15-rep prior and needs 25 clean reps", () => {
    const mean = { effectiveCostMs: 100, errorRate: 0.02 };
    const own = { effectiveCostMs: 140, errorRate: 0.1 };
    expect(captureBaseline({ ...own, cleanN: 24 }, mean, T0)).toBeNull();
    const baseline = captureBaseline({ ...own, cleanN: 25 }, mean, T0);
    expect(baseline?.effectiveCostMs).toBeCloseTo((140 * 25 + 100 * 15) / 40);
    expect(baseline?.errorRate).toBeCloseTo((0.1 * 25 + 0.02 * 15) / 40);
    expect(
      queueSkill(candidate("ld", { cleanN: 24 }), [], [], queueOptions),
    ).toEqual([]);
  });

  it("pairs a treated junction with a disjoint matched control", () => {
    const ld = candidate("ld", { carrierWords: ["world", "old"] });
    const measured = [
      ld,
      candidate("lt"), // shares a letter
      candidate("ou", { carrierWords: ["world"] }), // shares a word
      candidate("ps", { transitionClass: "hand-alt" }),
      candidate("mi", { effectiveCostMs: 200 }),
      candidate("rn", { effectiveCostMs: 125 }),
      candidate("ab", { cleanN: 10 }), // no baseline possible
    ];
    const queued = queueSkill(ld, measured, [], queueOptions);
    expect(queued.map((s) => [s.id, s.arm, s.pairedControlId])).toEqual([
      ["junc:ld", "treated", "junc:rn"],
      ["junc:rn", "control", undefined],
    ]);
    expect(queueSkill(ld, measured, queued, queueOptions)).toEqual([]);
    const next = queueSkill(candidate("eg"), measured, queued, queueOptions);
    expect(next.map((s) => s.id)).not.toContain("junc:rn");
    // falls back to an overlapping control rather than none
    expect(queueSkill(ld, [ld, candidate("lt")], [], queueOptions)[1]?.id).toBe(
      "junc:lt",
    );
    // controls are never practised
    const control = queued[1] as SkillTrackEntry;
    expect(practise(control, T0)).toBe(control);
  });

  it("walks queued -> clean_lock -> blend -> consolidating and ignores stray events", () => {
    const [queued] = queueSkill(candidate("ld"), [], [], queueOptions);
    const entry = queued as SkillTrackEntry;
    expect(advancePractice(entry, { type: "blend_done" }, T0)).toBe(entry);
    const lock = advancePractice(entry, { type: "start" }, T0);
    expect(lock.stage).toBe("clean_lock");
    expect(
      advancePractice(lock, { type: "clean_lock", cleanHits: 2, bursts: 2 }, T0)
        .stage,
    ).toBe("clean_lock");
    expect(consolidating().stage).toBe("consolidating");
  });

  it("masters only after >= 2 days >= 6h apart and >= 20 cold reps", () => {
    const start = consolidating();
    // warm reps right after practice, and drills, prove nothing
    expect(recordColdReps(start, observe(), T0 + HOUR)).toBe(start);
    expect(recordColdReps(start, observe({ source: "drill" }), T0 + DAY)).toBe(
      start,
    );

    const oneDay = recordColdReps(start, observe({ n: 200 }), T0 + DAY);
    expect(oneDay.stage).toBe("consolidating");
    expect(oneDay.coldChecks[0]).toMatchObject({ n: 200, passed: true });

    // 23:00 and 01:00 are two dates but one sitting
    const late = Date.UTC(2026, 0, 7, 23);
    const evening = recordColdReps(start, observe({ n: 100 }), late);
    const pastMidnight = recordColdReps(
      evening,
      observe({ n: 100 }),
      late + 2 * HOUR,
    );
    expect(pastMidnight.coldChecks).toHaveLength(1);
    expect(pastMidnight.stage).toBe("consolidating");

    const thin = [1, 2].reduce(
      (s, d) => recordColdReps(s, observe({ n: 9 }), T0 + d * DAY),
      start,
    );
    expect(thin.stage).toBe("consolidating"); // 18 reps

    const done = mastered();
    expect(done.stage).toBe("mastered");
    expect(done.netWpmDelta).toBeGreaterThan(0);
  });

  it("does not master when errors rose or the drop is within noise", () => {
    const run = (o: Partial<ColdObservation>): SkillTrackEntry =>
      [1, 2, 3, 4].reduce(
        (s, d) => recordColdReps(s, observe(o), T0 + d * DAY),
        consolidating(),
      );
    expect(run({ errorRate: 0.08 }).stage).toBe("consolidating");
    expect(run({ effectiveCostMs: 112 }).stage).toBe("consolidating"); // -7%
    expect(run({ effectiveCostMs: 107, n: 6 }).stage).toBe("consolidating"); // -11%, 24 reps
  });

  it("demotes on regression and takes the banked WPM back", () => {
    const top = mastered();
    expect(computeHonestSpeedBanked([top])).toBeGreaterThan(0);
    const holding = recordColdReps(top, observe(), T0 + 4 * DAY);
    expect(holding.stage).toBe("mastered");
    const slipped = recordColdReps(
      top,
      observe({ effectiveCostMs: 115 }),
      T0 + 5 * DAY,
    );
    expect(slipped).toMatchObject({ stage: "slipping", netWpmDelta: 0 });
    expect(computeHonestSpeedBanked([slipped])).toBe(0);
    // earning it back starts from fresh evidence
    const again = practise(slipped, T0 + 6 * DAY);
    expect(again).toMatchObject({ stage: "consolidating", coldChecks: [] });
  });

  it("banks only treated + mastered skills", () => {
    const top = mastered();
    expect(
      computeHonestSpeedBanked([
        { ...top, netWpmDelta: 1.5 },
        { ...top, netWpmDelta: 2, arm: "control" },
        { ...top, netWpmDelta: 4, stage: "consolidating" },
        { ...top, netWpmDelta: 8, stage: "slipping" },
      ]),
    ).toBe(1.5);
  });

  it("plans a blinded session-start cold check only when cold and due", () => {
    const measured = [candidate("ld"), candidate("rn")];
    const [ld, rn] = queueSkill(
      candidate("ld"),
      measured,
      [],
      queueOptions,
    ) as [SkillTrackEntry, SkillTrackEntry];
    const skills = [practise(ld, T0), rn];
    const later = T0 + 20 * HOUR;
    expect(planSessionColdCheck([ld, rn], later, T0)).toBeNull(); // only queued
    expect(planSessionColdCheck(skills, later, later - 5 * HOUR)).toBeNull();
    const plan = planSessionColdCheck(skills, later, T0);
    expect(plan).toMatchObject({ source: "cold_check", runs: 2 });
    expect(plan?.junctions.map((j) => j.feature)).toEqual(["ld", "rn"]);
    expect(Object.keys(plan?.junctions[0] ?? {}).sort()).toEqual([
      "carrierWords",
      "feature",
      "id",
    ]);
    expect(planSessionColdCheck(skills, later, undefined)).toEqual(plan);
    // mastered skills are re-checked every third day
    const top = mastered(); // last check on T0 + 3 days
    expect(planSessionColdCheck([top], T0 + 5 * DAY, T0)).toBeNull();
    expect(planSessionColdCheck([top], T0 + 6 * DAY, T0)).not.toBeNull();
  });
});

describe("shuffled-date null gate", () => {
  const SEEDS = 40;
  const DAYS = 20;
  const JUNCTIONS = 40;
  const TREATED = 6;

  /**
   * One typist through the whole pipeline: measure 40 junctions, queue the six
   * that LOOK worst (so selection luck is in play), then 20 days of cold reps.
   * Noise per Phase 0A: 17.6% split SD, 19 ms jitter, 2-4% errors.
   * `speedup` = 1 is a static typist.
   */
  function simulate(seed: number, avgIkiMs: number, speedup: number): number {
    const rng = makeRng(seed);
    const gauss = (): number =>
      Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
    const letter = (i: number): string => String.fromCharCode(97 + (i % 26));
    const junctions = Array.from({ length: JUNCTIONS }, (_, i) => ({
      feature: letter(i * 7) + letter(i * 11 + 3 + Math.floor(i / 26)),
      transitionClass: `class${i % 3}`,
      ikiMs:
        avgIkiMs * (0.85 + 0.2 * (i % 3)) * Math.max(0.5, 1 + 0.12 * gauss()),
      errorRate: 0.02 + 0.02 * rng(),
    }));
    const type = (
      j: (typeof junctions)[number],
      n: number,
      factor = 1,
    ): { effectiveCostMs: number; errorRate: number; n: number } => {
      let cost = 0;
      let errors = 0;
      for (let i = 0; i < n; i += 1) {
        cost += Math.max(
          15,
          j.ikiMs * factor * (1 + 0.176 * gauss()) + 19 * gauss(),
        );
        if (rng() < j.errorRate) {
          errors += 1;
          cost += 350 + 150 * rng();
        }
      }
      return { effectiveCostMs: cost / n, errorRate: errors / n, n };
    };

    const measured = junctions.map((j) => {
      const { n, ...m } = type(j, 25 + Math.floor(rng() * 40));
      return candidate(j.feature, {
        ...m,
        cleanN: n,
        transitionClass: j.transitionClass,
      });
    });
    let skills: SkillTrackEntry[] = [];
    for (const c of [...measured].sort(
      (a, b) => b.effectiveCostMs - a.effectiveCostMs,
    )) {
      if (skills.filter((s) => s.arm === "treated").length >= TREATED) break;
      skills.push(...queueSkill(c, measured, skills, queueOptions));
    }

    const byFeature = new Map(junctions.map((j) => [j.feature, j]));
    const days = Array.from({ length: DAYS }, () =>
      skills.map((s) =>
        type(
          byFeature.get(s.feature) as (typeof junctions)[number],
          5 + Math.floor(rng() * 8),
          s.arm === "treated" ? speedup : 1,
        ),
      ),
    );
    // Shuffle the dates: any "progress" left can only be an artefact.
    const shuffled = days
      .map((day) => ({ day, order: rng() }))
      .sort((a, b) => a.order - b.order);

    skills = skills.map((s) => practise(s, T0));
    for (const [d, { day }] of shuffled.entries()) {
      const now = T0 + (d + 1) * DAY;
      skills = skills.map((s, i) => {
        const next = recordColdReps(
          s,
          observe({
            source: "free",
            ...day[i],
            frequencyShare: 1 / JUNCTIONS,
            trimmedWpm: 12_000 / avgIkiMs,
          }),
          now,
        );
        return next.stage === "slipping" ? practise(next, now) : next;
      });
    }
    return computeHonestSpeedBanked(skills);
  }

  const run = (
    avgIkiMs: number,
    speedup: number,
  ): { median: number; mean: number } => {
    const banked = Array.from({ length: SEEDS }, (_, s) =>
      simulate(s + 1, avgIkiMs, speedup),
    ).sort((a, b) => a - b);
    return {
      median: ((banked[SEEDS / 2 - 1] ?? NaN) + (banked[SEEDS / 2] ?? NaN)) / 2,
      mean: banked.reduce((a, b) => a + b, 0) / SEEDS,
    };
  };

  it.each([60, 80, 110])(
    "banks a median <= 0.5 WPM for a static typist (%i ms/key)",
    (avgIkiMs) => {
      const { median, mean } = run(avgIkiMs, 1);
      expect(median).toBeLessThanOrEqual(0.5);
      // the median alone could hide a few seeds banking a lot
      expect(mean).toBeLessThanOrEqual(0.5);
    },
  );

  it("still banks a real 25% speed-up, so the gate isn't just always zero", () => {
    expect(run(80, 0.75).median).toBeGreaterThan(2);
  });
});
