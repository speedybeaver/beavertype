import type { CodePairBucketStats, OverallDiagnostics } from "./types";
import { physicalKeyDistance } from "./keyboard";
import { round2 } from "./math";

export const FINGER_GRAPH_MIN_SAMPLES = 5;
export const FINGER_GRAPH_HIGH_CONFIDENCE_SAMPLES = 10;
/** Collision ceiling on the Beta(1,1) posterior: passes 0/5 (0.143), rejects 1/5 (0.286). */
export const COLLISION_MAX_P_ROLL = 0.16;
export const COLLISION_MIN_FLIGHT_MS = 25;
export const COLLISION_MAX_KEY_DISTANCE = 2.2;
export const PROVEN_ROLL_MIN_P_ROLL = 0.25;

const MS_PER_CHAR_TO_WPM = 12_000;

export type FingerGraphConfidence = "medium" | "high";

export type FingerCollision = {
  fromCode: string;
  toCode: string;
  /** Raw clean rollover ratio rolloverCount / rolloverN. */
  rolloverRatio: number;
  /** Laplace-smoothed Beta(1,1) posterior (rolloverCount + 1) / (rolloverN + 2). */
  pRoll: number;
  meanFlightMs: number;
  rolloverN: number;
  confidence: FingerGraphConfidence;
  estimatedWpmTax: number;
  /** Hand-map clique this edge lives in, or null when the reverse direction is a proven roll. */
  cliqueId: string | null;
};

export type FingerClique = {
  id: string;
  codes: string[];
  confidence: FingerGraphConfidence;
  meanFlightMs: number;
};

export type DirectionalCollision = {
  fromCode: string;
  toCode: string;
  forwardRolloverRatio: number;
  forwardFlightMs: number;
  reverseRolloverRatio: number;
  reverseFlightMs: number | null;
  confidence: FingerGraphConfidence;
  estimatedWpmTax: number;
};

export type EmpiricalFingerGraph = {
  collisions: FingerCollision[];
  cliques: FingerClique[];
  keyToClique: Record<string, string>;
  directionalCollisions: DirectionalCollision[];
};

export type FingerGraphOptions = {
  /** Supplies the user's current speed (trimmedWpm) for estimatedWpmTax; tax is 0 without it. */
  diagnostics?: Pick<OverallDiagnostics, "trimmedWpm"> | null;
};

type Edge = {
  from: string;
  to: string;
  pair: CodePairBucketStats;
  pRoll: number;
  meanFlightMs: number | null;
};

export function parsePairKey(key: string): [string, string] | null {
  const i = key.indexOf("->");
  if (i <= 0 || i + 2 >= key.length) return null;
  return [key.slice(0, i), key.slice(i + 2)];
}

function isCollision(e: Edge): boolean {
  return (
    e.from !== e.to &&
    e.pair.rolloverN >= FINGER_GRAPH_MIN_SAMPLES &&
    e.pair.flightN >= FINGER_GRAPH_MIN_SAMPLES &&
    e.pRoll <= COLLISION_MAX_P_ROLL &&
    e.meanFlightMs !== null &&
    e.meanFlightMs >= COLLISION_MIN_FLIGHT_MS &&
    (physicalKeyDistance(e.from, e.to) ?? Infinity) <=
      COLLISION_MAX_KEY_DISTANCE
  );
}

function isProvenRoll(e: Edge): boolean {
  return (
    e.pair.rolloverN >= FINGER_GRAPH_MIN_SAMPLES &&
    (e.pRoll >= PROVEN_ROLL_MIN_P_ROLL ||
      (e.meanFlightMs !== null && e.meanFlightMs <= 0))
  );
}

const confidenceOf = (e: Edge): FingerGraphConfidence =>
  e.pair.rolloverN >= FINGER_GRAPH_HIGH_CONFIDENCE_SAMPLES ? "high" : "medium";

const rawRatio = (p: CodePairBucketStats): number =>
  p.rolloverN > 0 ? p.rolloverCount / p.rolloverN : 0;

/**
 * Typists who don't overlap keys have no rollover separation, so near-zero
 * rollover can't distinguish fingers (guard matching attribute.ts). Same-key
 * pairs are ignored: they can never roll.
 */
export function exhibitsRollover(
  codePairs: Readonly<Record<string, CodePairBucketStats>>,
): boolean {
  let count = 0;
  let n = 0;
  let maxPairRatio = 0;
  for (const [key, pair] of Object.entries(codePairs)) {
    const codes = parsePairKey(key);
    if (codes === null || codes[0] === codes[1]) continue;
    count += pair.rolloverCount;
    n += pair.rolloverN;
    if (pair.rolloverN >= FINGER_GRAPH_MIN_SAMPLES) {
      maxPairRatio = Math.max(maxPairRatio, rawRatio(pair));
    }
  }
  return (n > 0 && count / n >= 0.15) || maxPairRatio >= 0.3;
}

/**
 * Empirical finger-clique graph from directed physical key pairs.
 *
 * A directed collision A->B is a near-adjacent pair the user almost never
 * rolls (Beta(1,1) pRoll <= 0.16) with a positive flight gap. The undirected
 * hand map links A—B only when a direction collides and neither direction is
 * a proven roll; one-way collisions become directionalCollisions instead
 * (e.g. D->E collides while E->D rolls 60%: alt-fingering, not one finger).
 * Clusters merge strongest-edge-first and never across a proven-roll pair.
 */
export function buildEmpiricalFingerGraph(
  codePairs: Readonly<Record<string, CodePairBucketStats>>,
  options: FingerGraphOptions = {},
): EmpiricalFingerGraph {
  const edges = new Map<string, Edge>();
  let totalN = 0;
  let totalFlight = 0;
  let totalFlightN = 0;
  for (const [key, pair] of Object.entries(codePairs)) {
    const codes = parsePairKey(key);
    // same-key pairs (ll, ee) are one finger by definition: they'd only skew the reference flight
    if (codes === null || codes[0] === codes[1]) continue;
    totalN += pair.n;
    totalFlight += pair.sumFlightMs;
    totalFlightN += pair.flightN;
    edges.set(key, {
      from: codes[0],
      to: codes[1],
      pair,
      pRoll: (pair.rolloverCount + 1) / (pair.rolloverN + 2),
      meanFlightMs: pair.flightN > 0 ? pair.sumFlightMs / pair.flightN : null,
    });
  }

  if (!exhibitsRollover(codePairs)) {
    return {
      collisions: [],
      cliques: [],
      keyToClique: {},
      directionalCollisions: [],
    };
  }

  const refFlightMs = totalFlightN > 0 ? totalFlight / totalFlightN : 0;
  const wpm = options.diagnostics?.trimmedWpm ?? null;
  const avgMsPerChar = wpm !== null && wpm > 0 ? MS_PER_CHAR_TO_WPM / wpm : 0;
  const wpmTax = (e: Edge): number => {
    if (avgMsPerChar <= 0 || totalN <= 0 || e.meanFlightMs === null) return 0;
    const saved =
      (e.pair.n / totalN) * Math.max(0, e.meanFlightMs - refFlightMs);
    const improved = Math.max(1, avgMsPerChar - saved);
    return round2(
      MS_PER_CHAR_TO_WPM / improved - MS_PER_CHAR_TO_WPM / avgMsPerChar,
    );
  };

  // Conflict-constrained clustering: strongest same-finger evidence merges
  // first, and two clusters never merge across a proven-roll pair (either
  // direction), so one weak bridge (R->S) can't chain S into [C,D,F,G,R,T].
  const provenRolls = new Set<string>();
  for (const [key, e] of edges) if (isProvenRoll(e)) provenRolls.add(key);
  const rolls = (u: string, v: string): boolean =>
    provenRolls.has(`${u}->${v}`) || provenRolls.has(`${v}->${u}`);

  const clusterOf = new Map<string, string[]>();
  const ensure = (x: string): string[] => {
    let c = clusterOf.get(x);
    if (c === undefined) {
      c = [x];
      clusterOf.set(x, c);
    }
    return c;
  };

  const collisionEdges: Edge[] = [];
  const candidates: Edge[] = [];
  const directional: DirectionalCollision[] = [];
  for (const [, e] of [...edges].sort(([a], [b]) => a.localeCompare(b))) {
    if (!isCollision(e)) continue;
    collisionEdges.push(e);
    const reverse = edges.get(`${e.to}->${e.from}`);
    const reverseRolls = reverse !== undefined && isProvenRoll(reverse);
    if (reverseRolls) {
      directional.push({
        fromCode: e.from,
        toCode: e.to,
        forwardRolloverRatio: round2(rawRatio(e.pair)),
        forwardFlightMs: round2(e.meanFlightMs ?? 0),
        reverseRolloverRatio: round2(rawRatio(reverse.pair)),
        reverseFlightMs:
          reverse.meanFlightMs !== null ? round2(reverse.meanFlightMs) : null,
        confidence: confidenceOf(e),
        estimatedWpmTax: wpmTax(e),
      });
    }
    if (!reverseRolls && !isProvenRoll(e)) candidates.push(e);
  }
  candidates.sort(
    (a, b) =>
      a.pRoll - b.pRoll ||
      b.pair.rolloverN - a.pair.rolloverN ||
      (b.meanFlightMs ?? 0) - (a.meanFlightMs ?? 0) ||
      `${a.from}->${a.to}`.localeCompare(`${b.from}->${b.to}`),
  );
  const linked = new Set<string>();
  for (const e of candidates) {
    const c1 = ensure(e.from);
    const c2 = ensure(e.to);
    if (c1 !== c2) {
      if (c1.some((u) => c2.some((v) => rolls(u, v)))) continue;
      c1.push(...c2);
      for (const x of c2) clusterOf.set(x, c1);
    }
    linked.add(`${e.from}->${e.to}`);
  }

  const groups = [...new Set(clusterOf.values())].filter((g) => g.length > 1);

  const keyToClique: Record<string, string> = {};
  const cliques: FingerClique[] = [];
  for (const group of groups) {
    const codes = [...group].sort();
    const id = codes.join("+");
    for (const c of codes) keyToClique[c] = id;
    const members = collisionEdges.filter(
      (e) => linked.has(`${e.from}->${e.to}`) && keyToClique[e.from] === id,
    );
    let flight = 0;
    let flightN = 0;
    for (const e of members) {
      flight += e.pair.sumFlightMs;
      flightN += e.pair.flightN;
    }
    cliques.push({
      id,
      codes,
      confidence: members.some((e) => confidenceOf(e) === "high")
        ? "high"
        : "medium",
      meanFlightMs: flightN > 0 ? round2(flight / flightN) : 0,
    });
  }
  cliques.sort((a, b) => a.id.localeCompare(b.id));

  const collisions: FingerCollision[] = collisionEdges.map((e) => ({
    fromCode: e.from,
    toCode: e.to,
    rolloverRatio: round2(rawRatio(e.pair)),
    pRoll: Math.round(e.pRoll * 10_000) / 10_000,
    meanFlightMs: round2(e.meanFlightMs ?? 0),
    rolloverN: e.pair.rolloverN,
    confidence: confidenceOf(e),
    estimatedWpmTax: wpmTax(e),
    cliqueId: linked.has(`${e.from}->${e.to}`)
      ? (keyToClique[e.from] ?? null)
      : null,
  }));
  collisions.sort(
    (a, b) =>
      b.estimatedWpmTax - a.estimatedWpmTax ||
      `${a.fromCode}->${a.toCode}`.localeCompare(`${b.fromCode}->${b.toCode}`),
  );

  return {
    collisions,
    cliques,
    keyToClique,
    directionalCollisions: directional,
  };
}
