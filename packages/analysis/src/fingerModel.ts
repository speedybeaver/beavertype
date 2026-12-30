import type { CodePairBucketStats } from "./types";
import {
  buildEmpiricalFingerGraph,
  parsePairKey,
  type EmpiricalFingerGraph,
} from "./fingerGraph";
import { ANSI_KEY_GEOMETRY, physicalKeyDistance } from "./keyboard";
import { round2 } from "./math";
import { computeDoubleLetterFloorMs } from "./stats";

/** 1 = thumb … 5 = pinky. */
export type FingerId =
  | "L5"
  | "L4"
  | "L3"
  | "L2"
  | "L1"
  | "R1"
  | "R2"
  | "R3"
  | "R4"
  | "R5";

export type FingerAssignmentSource =
  | "factor_graph"
  | "user_fixed"
  | "video_scan"
  | "prior";

export type KeyFingerEstimate = {
  finger: FingerId;
  /** 0..1 */
  confidence: number;
  source: FingerAssignmentSource;
};

export type ContextFingerOverride = {
  toFinger: FingerId;
  /** 0..1 */
  confidence: number;
  source: FingerAssignmentSource;
};

export type PersonalFingerModel = {
  version: "fm1.0";
  doubleLetterFloorMs: number | null;
  keys: Record<string, KeyFingerEstimate>;
  /** Directed pair "KeyD->KeyE": the finger that hits KeyE right after KeyD. */
  contextOverrides: Record<string, ContextFingerOverride>;
};

export type PersonalFingerModelInput = {
  codePairs: Readonly<Record<string, CodePairBucketStats>>;
  /** From exhibitsRollover(codePairs). */
  userExhibitsRollover: boolean;
  /** Built from codePairs when omitted. */
  fingerGraph?: Pick<EmpiricalFingerGraph, "directionalCollisions">;
  userOverrides?: Readonly<Record<string, FingerId>>;
  /** Directed pair "KeyD->KeyE" -> finger that hits KeyE. */
  contextUserOverrides?: Readonly<Record<string, FingerId>>;
};

/** canPrescribeAltFinger needs at least this confidence in every finger it names. */
export const PRESCRIBE_MIN_CONFIDENCE = 0.75;

const ROLL_MIN_N = 5;
const ROLL_MIN_RATE = 0.15;
const COLLISION_MIN_N = 10;
/** Beta(1,1) posterior mean + 1 sd: passes 0/10 and 1/20, rejects 1/10. */
const COLLISION_MAX_ROLL_UPPER = 0.2;
/** Used while F_0 is unknown. */
const FALLBACK_FLOOR_MS = 25;
const TRAVEL_MS_PER_KEY = 15;

// Log-odds weights.
const DISTANCE_WEIGHT = 1;
const TEXTBOOK_BONUS = 1;
const CANNOT_LINK = -8;
const MUST_LINK = 4;
const CROSSED_FINGERS = -4;

const BEAM_WIDTH = 32;
const MAX_CANDIDATE_DISTANCE = 2.2;
/** Evidence must beat the bare prior by this much before a key counts as measured. */
const MIN_EVIDENCE_GAIN = 0.5;
const PRIOR_CONFIDENCE_CAP = 0.5;
const NO_ROLLOVER_CONFIDENCE_CAP = 0.4;
const MAX_INFERRED_CONFIDENCE = 0.99;

/** Left to right across the keyboard, so index order is x order. */
const FINGERS: readonly FingerId[] = [
  "L5",
  "L4",
  "L3",
  "L2",
  "L1",
  "R1",
  "R2",
  "R3",
  "R4",
  "R5",
];
const fingerIndex = (f: FingerId): number => FINGERS.indexOf(f);

/** Home key per non-thumb finger. */
const HOME: readonly (readonly [FingerId, string])[] = [
  ["L5", "KeyA"],
  ["L4", "KeyS"],
  ["L3", "KeyD"],
  ["L2", "KeyF"],
  ["R2", "KeyJ"],
  ["R3", "KeyK"],
  ["R4", "KeyL"],
  ["R5", "Semicolon"],
];

const letterCodes = (s: string): string[] =>
  Array.from(s, (c) => `Key${c.toUpperCase()}`);

/** The 3x10 letter block. Punctuation codes are in because Dvorak/Colemak put letters there. */
const TEXTBOOK: Readonly<Record<string, FingerId>> = Object.fromEntries(
  (
    [
      ["L5", letterCodes("qaz")],
      ["L4", letterCodes("wsx")],
      ["L3", letterCodes("edc")],
      ["L2", letterCodes("rfvtgb")],
      ["R2", letterCodes("yhnujm")],
      ["R3", [...letterCodes("ik"), "Comma"]],
      ["R4", [...letterCodes("ol"), "Period"]],
      ["R5", ["KeyP", "Semicolon", "Slash"]],
    ] satisfies [FingerId, string[]][]
  ).flatMap(([finger, codes]) => codes.map((code) => [code, finger] as const)),
);

type Candidate = { finger: FingerId; index: number; prior: number };

/** The 2-3 fingers that plausibly reach `code`, best prior first. */
function candidatesFor(code: string): Candidate[] {
  const textbook = TEXTBOOK[code];
  if (textbook === undefined) return [];
  const reach = HOME.filter(([finger]) => finger.startsWith(textbook.charAt(0)))
    .map(([finger, home]) => ({
      finger,
      distance: physicalKeyDistance(code, home) ?? Infinity,
    }))
    .sort((a, b) => a.distance - b.distance);
  return reach
    .filter(
      (c, i) =>
        i < 2 ||
        c.finger === textbook ||
        (i === 2 && c.distance <= MAX_CANDIDATE_DISTANCE),
    )
    .map(({ finger, distance }) => ({
      finger,
      index: fingerIndex(finger),
      prior:
        -DISTANCE_WEIGHT * distance +
        (finger === textbook ? TEXTBOOK_BONUS : 0),
    }))
    .sort((a, b) => b.prior - a.prior);
}

const CANDIDATES: ReadonlyMap<string, Candidate[]> = new Map(
  Object.keys(TEXTBOOK).map((code) => [code, candidatesFor(code)]),
);

function keyX(code: string): number | null {
  const geo = ANSI_KEY_GEOMETRY[code];
  return geo === undefined ? null : geo.col + geo.width / 2;
}

const shrink = (n: number): number => n / (n + 5);

/** Rollover this frequent takes two fingers. Returns a negative log-odds weight, or 0. */
function rollEvidence(pair: CodePairBucketStats | undefined): number {
  if (pair === undefined || pair.rolloverN < ROLL_MIN_N) return 0;
  return pair.rolloverCount / pair.rolloverN > ROLL_MIN_RATE
    ? CANNOT_LINK * shrink(pair.rolloverN)
    : 0;
}

/** Never rolled, and as slow as lifting one finger and moving it over. */
function collisionEvidence(
  pair: CodePairBucketStats | undefined,
  distance: number,
  floorMs: number | null,
): number {
  if (
    pair === undefined ||
    pair.rolloverN < COLLISION_MIN_N ||
    pair.flightN < COLLISION_MIN_N
  ) {
    return 0;
  }
  const a = pair.rolloverCount + 1;
  const b = pair.rolloverN - pair.rolloverCount + 1;
  const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
  if (a / (a + b) + sd > COLLISION_MAX_ROLL_UPPER) return 0;

  const gapMs = pair.sumFlightMs / pair.flightN;
  const expectedMs =
    (floorMs ?? FALLBACK_FLOOR_MS) + TRAVEL_MS_PER_KEY * distance;
  // Only the fast side is bounded tightly: a quicker gap needs a second finger,
  // while far slower ones are hesitation and say nothing about fingers.
  if (gapMs < expectedMs * 0.75 || gapMs > expectedMs * 2.5) return 0;
  return MUST_LINK * shrink(pair.rolloverN);
}

type Link = {
  other: number;
  /** Log-odds added when both keys share a finger. */
  same: number;
  /** Rolled pair: +1 when `other` lies to the right, -1 to the left, 0 when not rolled. */
  side: number;
};

type HandKey = {
  code: string;
  pinned: boolean;
  candidates: Candidate[];
  links: Link[];
};

function linkScore(link: Link, finger: number, otherFinger: number): number {
  if (finger === otherFinger) return link.same;
  return link.side * (otherFinger - finger) < 0 ? CROSSED_FINGERS : 0;
}

/** Score of giving key `i` its candidate `c`, given everyone already assigned (-1 = not yet). */
function localScore(
  keys: readonly HandKey[],
  assigned: ArrayLike<number>,
  i: number,
  c: number,
): number {
  const key = keys[i] as HandKey;
  const candidate = key.candidates[c] as Candidate;
  let score = candidate.prior;
  for (const link of key.links) {
    const o = assigned[link.other] as number;
    if (o < 0) continue;
    const other = (keys[link.other] as HandKey).candidates[o] as Candidate;
    score += linkScore(link, candidate.index, other.index);
  }
  return score;
}

/** Total score; pair terms are counted once because later keys are still unassigned. */
function totalScore(keys: readonly HandKey[], state: Int8Array): number {
  const partial = new Int8Array(keys.length).fill(-1);
  let score = 0;
  for (let i = 0; i < keys.length; i += 1) {
    const c = state[i] as number;
    score += localScore(keys, partial, i, c);
    partial[i] = c;
  }
  return score;
}

/** Coordinate ascent to a local optimum in place, leaving key `clamped` alone. */
function settle(
  keys: readonly HandKey[],
  state: Int8Array,
  clamped: number,
): void {
  for (let sweep = 0; sweep < 4; sweep += 1) {
    let changed = false;
    for (let i = 0; i < keys.length; i += 1) {
      const count = (keys[i] as HandKey).candidates.length;
      if (i === clamped || count < 2) continue;
      const current = state[i] as number;
      let best = current;
      let bestScore = localScore(keys, state, i, current);
      for (let c = 0; c < count; c += 1) {
        if (c === current) continue;
        const score = localScore(keys, state, i, c);
        if (score > bestScore) {
          best = c;
          bestScore = score;
        }
      }
      if (best !== current) {
        state[i] = best;
        changed = true;
      }
    }
    if (!changed) return;
  }
}

/**
 * Beam search over joint assignments, then per key the best joint score with
 * that key forced onto each finger (max-marginals): moving one key may only be
 * cheap if its neighbours move too, and that has to count against confidence.
 */
function solveHand(
  keys: readonly HandKey[],
): { best: number; marginals: number[] }[] {
  if (keys.length === 0) return [];
  let beam: { state: Int8Array; score: number }[] = [
    { state: new Int8Array(keys.length).fill(-1), score: 0 },
  ];
  for (let i = 0; i < keys.length; i += 1) {
    const grown: typeof beam = [];
    for (const { state, score } of beam) {
      const count = (keys[i] as HandKey).candidates.length;
      for (let c = 0; c < count; c += 1) {
        const next = state.slice();
        next[i] = c;
        grown.push({
          state: next,
          score: score + localScore(keys, state, i, c),
        });
      }
    }
    // Array.sort is stable, so ties always resolve the same way
    grown.sort((a, b) => b.score - a.score);
    beam = grown.slice(0, BEAM_WIDTH);
  }

  const top = beam[0] as (typeof beam)[number];
  const marginals = keys.map((k) => k.candidates.map(() => -Infinity));
  let bestScore = -Infinity;
  let bestState = top.state;
  const consider = (state: Int8Array, score: number): void => {
    for (let i = 0; i < keys.length; i += 1) {
      const row = marginals[i] as number[];
      const c = state[i] as number;
      if (score > (row[c] as number)) row[c] = score;
    }
    if (score > bestScore) {
      bestScore = score;
      bestState = state;
    }
  };
  for (const { state, score } of beam) consider(state, score);
  for (let i = 0; i < keys.length; i += 1) {
    const count = (keys[i] as HandKey).candidates.length;
    for (let c = 0; c < count; c += 1) {
      if (c === top.state[i]) continue;
      const state = top.state.slice();
      state[i] = c;
      settle(keys, state, i);
      consider(state, totalScore(keys, state));
    }
  }
  return marginals.map((row, i) => ({
    best: bestState[i] as number,
    marginals: row,
  }));
}

/** Log-odds lead of `best` over the runner-up. */
function margin(scores: readonly number[], best: number): number {
  let second = -Infinity;
  for (const [i, s] of scores.entries()) {
    if (i !== best && s > second) second = s;
  }
  return (scores[best] as number) - second;
}

function buildHand(
  hand: "L" | "R",
  input: PersonalFingerModelInput,
  floorMs: number | null,
  directional: ReadonlySet<string>,
): HandKey[] {
  const pins = input.userOverrides ?? {};
  const keys: HandKey[] = [];
  for (const code of new Set([
    ...Object.keys(pins),
    ...HOME.map(([, home]) => home),
    ...Object.keys(TEXTBOOK),
  ])) {
    const pin = pins[code];
    const onHand = (pin ?? TEXTBOOK[code])?.startsWith(hand) === true;
    if (!onHand || keyX(code) === null) continue;
    keys.push({
      code,
      pinned: pin !== undefined,
      candidates:
        pin !== undefined
          ? [{ finger: pin, index: fingerIndex(pin), prior: 0 }]
          : (CANDIDATES.get(code) ?? []),
      links: [],
    });
  }

  for (let i = 0; i < keys.length; i += 1) {
    const a = keys[i] as HandKey;
    for (let j = i + 1; j < keys.length; j += 1) {
      const b = keys[j] as HandKey;
      const ab = `${a.code}->${b.code}`;
      const ba = `${b.code}->${a.code}`;
      // One-way collisions are alt-fingering: pass 2 owns them.
      if (directional.has(ab) || directional.has(ba)) continue;
      const pairAB = input.codePairs[ab];
      const pairBA = input.codePairs[ba];
      if (pairAB === undefined && pairBA === undefined) continue;

      let same = Math.min(rollEvidence(pairAB), rollEvidence(pairBA));
      let side = 0;
      if (same < 0) {
        side = Math.sign((keyX(b.code) as number) - (keyX(a.code) as number));
      } else if (input.userExhibitsRollover) {
        const distance = physicalKeyDistance(a.code, b.code) ?? Infinity;
        same = Math.max(
          collisionEvidence(pairAB, distance, floorMs),
          collisionEvidence(pairBA, distance, floorMs),
        );
      }
      if (same === 0) continue;
      a.links.push({ other: j, same, side });
      b.links.push({ other: i, same, side: -side });
    }
  }
  return keys;
}

/**
 * Pass 2: "D->E collides, E->D rolls" while the base map has both keys on one
 * finger. The roll must be using another finger in that context only, so it
 * becomes an override for that directed pair and the base map stays untouched.
 */
function resolveContext(
  from: string,
  to: string,
  pair: CodePairBucketStats | undefined,
  keys: Readonly<Record<string, KeyFingerEstimate>>,
): ContextFingerOverride | null {
  const fromKey = keys[from];
  const toKey = keys[to];
  const roll = rollEvidence(pair);
  if (fromKey === undefined || toKey === undefined || roll === 0) return null;
  if (fromKey.finger !== toKey.finger || toKey.source === "user_fixed") {
    return null;
  }
  const side = Math.sign((keyX(to) as number) - (keyX(from) as number));
  const shared = fingerIndex(fromKey.finger);
  const score = (c: Candidate, sideOfMoved: number): number =>
    c.prior +
    (c.index === shared
      ? roll
      : sideOfMoved * (c.index - shared) < 0
        ? CROSSED_FINGERS
        : 0);

  const options = CANDIDATES.get(to) ?? [];
  let best: Candidate | null = null;
  for (const c of options) {
    if (c.index === shared) continue;
    if (best === null || score(c, side) > score(best, side)) best = c;
  }
  if (best === null) return null;

  // Each alternative's cost relative to the base finger, so "`to` moved" and
  // "`from` moved" compete fairly: timing alone can't tell those two apart.
  const baseline = (cs: readonly Candidate[]): number =>
    cs.find((c) => c.index === shared)?.prior ?? 0;
  const won = score(best, side) - baseline(options);
  let total = 0;
  for (const c of options) {
    total += Math.exp(score(c, side) - baseline(options) - won);
  }
  if (fromKey.source !== "user_fixed") {
    const fromOptions = CANDIDATES.get(from) ?? [];
    for (const c of fromOptions) {
      if (c.index === shared) continue;
      total += Math.exp(score(c, -side) - baseline(fromOptions) - won);
    }
  }
  return {
    toFinger: best.finger,
    confidence: round2(Math.min(MAX_INFERRED_CONFIDENCE, 1 / total)),
    source: "factor_graph",
  };
}

/**
 * Which finger the user really puts on each key, inferred from timing alone.
 *
 * Pass 1 finds the joint key -> finger map per hand that best explains a mild
 * reach prior, rollovers (two fingers, normally uncrossed) and collisions (one
 * finger); keys fixed by the user are hard constraints that propagate to their
 * neighbours. Pass 2 adds per-direction overrides for one-way alt-fingering.
 *
 * Without rollover, slow pairs prove nothing about fingers, so collisions are
 * ignored and every inferred confidence is capped low.
 */
export function buildPersonalFingerModel(
  input: PersonalFingerModelInput,
): PersonalFingerModel {
  const { codePairs, userExhibitsRollover } = input;
  const floorMs = computeDoubleLetterFloorMs(codePairs);
  const { directionalCollisions } =
    input.fingerGraph ?? buildEmpiricalFingerGraph(codePairs);
  const directional = new Set(
    directionalCollisions.map((d) => `${d.fromCode}->${d.toCode}`),
  );

  const keys: Record<string, KeyFingerEstimate> = {};
  for (const [code, finger] of Object.entries(input.userOverrides ?? {})) {
    keys[code] = { finger, confidence: 1, source: "user_fixed" };
  }
  for (const hand of ["L", "R"] as const) {
    const handKeys = buildHand(hand, input, floorMs, directional);
    for (const [i, { best, marginals }] of solveHand(handKeys).entries()) {
      const key = handKeys[i] as HandKey;
      if (key.pinned) continue;
      const priors = key.candidates.map((c) => c.prior);
      const measured =
        margin(marginals, best) - margin(priors, best) >= MIN_EVIDENCE_GAIN;
      let confidence = Math.min(
        measured ? MAX_INFERRED_CONFIDENCE : PRIOR_CONFIDENCE_CAP,
        1 / (1 + Math.exp(-margin(marginals, best))),
      );
      if (!userExhibitsRollover) {
        confidence = Math.min(confidence, NO_ROLLOVER_CONFIDENCE_CAP);
      }
      keys[key.code] = {
        finger: (key.candidates[best] as Candidate).finger,
        confidence: round2(confidence),
        source: measured ? "factor_graph" : "prior",
      };
    }
  }

  const contextOverrides: Record<string, ContextFingerOverride> = {};
  for (const d of directionalCollisions) {
    // the collision runs from -> to, so the roll runs to -> from
    const rolled = `${d.toCode}->${d.fromCode}`;
    const override = resolveContext(
      d.toCode,
      d.fromCode,
      codePairs[rolled],
      keys,
    );
    if (override !== null) contextOverrides[rolled] = override;
  }
  for (const [pair, toFinger] of Object.entries(
    input.contextUserOverrides ?? {},
  )) {
    if (parsePairKey(pair) === null) continue;
    contextOverrides[pair] = {
      toFinger,
      confidence: 1,
      source: "user_fixed",
    };
  }

  return {
    version: "fm1.0",
    doubleLetterFloorMs: floorMs,
    keys,
    contextOverrides,
  };
}

/**
 * Whether coaching copy may name fingers for A->B. False when either finger is
 * a guess, or when the opposite direction shows an unexplained alt-fingering
 * (then "your finger for this key" has no single answer).
 */
export function canPrescribeAltFinger(
  model: PersonalFingerModel,
  codeA: string,
  codeB: string,
): boolean {
  if (codeA === codeB) return false;
  const from = model.keys[codeA];
  const to = model.contextOverrides[`${codeA}->${codeB}`] ?? model.keys[codeB];
  const reverse = model.contextOverrides[`${codeB}->${codeA}`];
  if (from === undefined || to === undefined) return false;
  return (
    Math.min(from.confidence, to.confidence, reverse?.confidence ?? 1) >=
    PRESCRIBE_MIN_CONFIDENCE
  );
}
