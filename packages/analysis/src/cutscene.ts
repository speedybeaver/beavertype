import type { AlignedKeystroke, AlignedLog, RawLogV1_1 } from "./types";
import type { EmpiricalFingerGraph } from "./fingerGraph";
import { align, SPACE_TOKEN } from "./align";

export const DEFAULT_CUTSCENE_MAX_LOGS = 100;

export type CutsceneKeyEvent = {
  code: string;
  key: string;
  /** Press time relative to the clip start (ms). */
  tRelMs: number;
  dMs: number | null;
  cliqueId: string | null;
  flightFromPrevMs: number | null;
  isError: boolean;
};

export type CutsceneComparison = {
  label: string;
  word: string;
  sourceLogId: string;
  events: CutsceneKeyEvent[];
};

export type CutsceneClip = {
  feature: string;
  word: string;
  sourceLogId: string;
  startMs: number;
  endMs: number;
  events: CutsceneKeyEvent[];
  bestComparison: CutsceneComparison | null;
};

export type CutsceneOptions = {
  /** Newest-first logs scanned at most (default 100). */
  maxLogsToScan?: number;
};

type Occurrence = {
  logId: string;
  word: string;
  keys: AlignedKeystroke[];
  costMs: number;
  isError: boolean;
};

function safeAlign(log: RawLogV1_1): AlignedLog | null {
  try {
    return align(log);
  } catch {
    return null;
  }
}

function toEvents(
  keys: readonly AlignedKeystroke[],
  graph: EmpiricalFingerGraph | null,
): CutsceneKeyEvent[] {
  const start = keys[0]?.t ?? 0;
  return keys.map((ks) => ({
    code: ks.code,
    key: ks.key,
    tRelMs: Math.round((ks.t - start) * 10) / 10,
    dMs: ks.d,
    cliqueId: graph?.keyToClique[ks.code] ?? null,
    flightFromPrevMs: ks.flightMs,
    isError: ks.error !== null,
  }));
}

function wordAt(target: string, pos: number): string {
  const start = target.lastIndexOf(" ", pos - 1) + 1;
  const end = target.indexOf(" ", pos);
  return target.slice(start, end === -1 ? undefined : end);
}

const isEdit = (ks: AlignedKeystroke): boolean =>
  ks.kind === "backspace" || ks.kind === "word_delete";

/** Every fully-typed occurrence of `feature` in one aligned log (trace range covering its target positions). */
function findOccurrences(aligned: AlignedLog, feature: string): Occurrence[] {
  const needle = feature.split(SPACE_TOKEN).join(" ");
  const len = needle.length;
  const { target, trace } = aligned;
  const out: Occurrence[] = [];
  if (len === 0) return out;
  // ponytail: O(trace x occurrences) scan; fine for bounded test-length logs
  for (
    let i = target.indexOf(needle);
    i !== -1;
    i = target.indexOf(needle, i + 1)
  ) {
    let first = -1;
    let last = -1;
    const covered = new Set<number>();
    trace.forEach((ks, idx) => {
      if (
        ks.targetPos !== null &&
        ks.targetPos >= i &&
        ks.targetPos < i + len
      ) {
        if (first < 0) first = idx;
        last = idx;
        covered.add(ks.targetPos);
      }
    });
    if (covered.size < len || first < 0) continue;
    const keys = trace
      .slice(first, last + 1)
      .filter((ks) => ks.kind !== "modifier");
    const firstKey = keys[0];
    const lastKey = keys[keys.length - 1];
    if (firstKey === undefined || lastKey === undefined) continue;
    const letterPos = needle.startsWith(" ") ? i + 1 : i;
    out.push({
      logId: aligned.logId,
      word: wordAt(target, letterPos),
      keys,
      costMs: lastKey.t - firstKey.t,
      isError: keys.some((ks) => ks.error !== null || isEdit(ks)),
    });
  }
  return out;
}

/**
 * Lazy Stage 1 keycap cutscene: scans newest-first logs (at most
 * maxLogsToScan), aligning one at a time, for a representative costly
 * occurrence of `feature` (an error rep if any, else the slowest clean rep)
 * and a clean fast comparison (the user's fastest clean rep of the feature,
 * else their cleanest roll of the same kind). Stops as soon as it holds an
 * error rep plus a clean rep at or under the log's median pace.
 */
export function extractCutsceneClip(
  logsNewestFirst: readonly RawLogV1_1[],
  feature: string,
  fingerGraph: EmpiricalFingerGraph | null,
  options: CutsceneOptions = {},
): CutsceneClip | null {
  const maxLogs = options.maxLogsToScan ?? DEFAULT_CUTSCENE_MAX_LOGS;
  const steps = Math.max(1, Array.from(feature).length - 1);
  const wantsBoundary = feature.includes(SPACE_TOKEN);

  let errorRep: Occurrence | null = null;
  let slowestClean: Occurrence | null = null;
  let fastestClean: Occurrence | null = null;
  let fastEnough = false;
  let bestRoll: Occurrence | null = null;

  for (const log of logsNewestFirst.slice(0, Math.max(0, maxLogs))) {
    const aligned = safeAlign(log);
    if (aligned === null) continue;
    const medianIki = aligned.summary.medianIkiMs ?? Infinity;

    for (const occ of findOccurrences(aligned, feature)) {
      if (occ.isError) {
        errorRep ??= occ;
        continue;
      }
      if (slowestClean === null || occ.costMs > slowestClean.costMs) {
        slowestClean = occ;
      }
      if (fastestClean === null || occ.costMs < fastestClean.costMs) {
        fastestClean = occ;
      }
      if (occ.costMs <= steps * medianIki) fastEnough = true;
    }

    // Fallback comparison: fastest clean rolled pair of the same kind.
    let prev: AlignedKeystroke | null = null;
    for (const ks of aligned.trace) {
      if (ks.kind === "modifier") continue;
      const clean = ks.kind === "char" && ks.error === null && !ks.wasDeleted;
      if (
        clean &&
        prev !== null &&
        ks.transition !== null &&
        ks.isWordBoundary === wantsBoundary &&
        ks.overlapMs !== null &&
        ks.overlapMs > 0 &&
        ks.ikiMs !== null &&
        (bestRoll === null || ks.ikiMs < bestRoll.costMs) &&
        ks.targetPos !== null
      ) {
        bestRoll = {
          logId: aligned.logId,
          word: wordAt(aligned.target, ks.targetPos),
          keys: [prev, ks],
          costMs: ks.ikiMs,
          isError: false,
        };
      }
      prev = clean ? ks : null;
    }

    if (errorRep !== null && fastEnough) break;
  }

  const rep = errorRep ?? slowestClean;
  if (rep === null) return null;
  const best =
    fastestClean !== null && fastestClean !== rep ? fastestClean : null;
  const comparison = best ?? bestRoll;

  const first = rep.keys[0];
  const last = rep.keys[rep.keys.length - 1];
  return {
    feature,
    word: rep.word,
    sourceLogId: rep.logId,
    startMs: first?.t ?? 0,
    endMs: last?.t ?? 0,
    events: toEvents(rep.keys, fingerGraph),
    bestComparison:
      comparison === null
        ? null
        : {
            label:
              comparison === best
                ? `Your fastest clean ${feature}`
                : "Your cleanest roll",
            word: comparison.word,
            sourceLogId: comparison.logId,
            events: toEvents(comparison.keys, fingerGraph),
          },
  };
}

/** Same cutscene player input for any clicked word in TraceInspector (no comparison). */
export function extractWordCutsceneClip(
  log: RawLogV1_1,
  wordIdx: number,
  fingerGraph: EmpiricalFingerGraph | null,
): CutsceneClip | null {
  const aligned = safeAlign(log);
  if (aligned === null) return null;
  const keys = aligned.trace.filter(
    (ks) => ks.kind !== "modifier" && ks.wordIndex === wordIdx,
  );
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (first === undefined || last === undefined) return null;
  const word = aligned.target.split(" ")[wordIdx] ?? "";
  return {
    feature: word,
    word,
    sourceLogId: aligned.logId,
    startMs: first.t,
    endMs: last.t,
    events: toEvents(keys, fingerGraph),
    bestComparison: null,
  };
}
