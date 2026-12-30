import type {
  AccumulateOptions,
  ChunkBucketStats,
  CodePairBucketStats,
  CollapsedChunkStats,
  AlignedLog,
  CollapsedStats,
  CollapsedTransitionStats,
  CollapseOptions,
  TransitionBucketStats,
  WeekBucket,
  WeekRunMeta,
  WindowedStats,
} from "./types";
import {
  createEmptyPollingHits,
  estimatePollingQuantumFromHits,
  POLLING_QUANTUM_CANDIDATES,
  recordPollingSample,
  round2,
} from "./math";
import { formatTransitionChar } from "./align";

/**
 * Bump when accumulate() gains fields: caches built with an older version should
 * be re-accumulated from raw logs. 2 = Draft 2 (codePairs, codeToKey, chunks, unrecoveredErrs).
 * 3 = V2.0a (same-key codePairs, for the double-letter flight floor).
 */
export const STATS_SCHEMA_VERSION = 3;
/** Omission bridge IKI at/above this multiple of the log median IKI counts as a light-tap skip. */
export const SLOW_BRIDGE_IKI_MULTIPLE = 1.65;

export const DEFAULT_PAUSE_CUTOFF_MULTIPLE = 2.5;
export const DEFAULT_PAUSE_CUTOFF_FLOOR_MS = 250;
export const DEFAULT_PAUSE_CUTOFF_CEILING_MS = 2000;
export const DEFAULT_MAX_RECOVERY_MS = 10_000;
export const DEFAULT_DECAY_HALF_LIFE_WEEKS = 4;

const MS_PER_DAY = 86_400_000;
const MS_PER_WEEK = 7 * MS_PER_DAY;
const ISO_WEEK_RE = /^(\d{4})-W(\d{2})$/;

/** Converts a UTC epoch millisecond timestamp to an ISO-8601 week key ("YYYY-Www"). */
export function toIsoWeekKey(timestampMs: number): string {
  const src = new Date(timestampMs);
  const utc = new Date(
    Date.UTC(src.getUTCFullYear(), src.getUTCMonth(), src.getUTCDate()),
  );
  const isoDay = utc.getUTCDay() === 0 ? 7 : utc.getUTCDay();
  // Shift to nearest Thursday (ISO-8601 week-year rule).
  utc.setUTCDate(utc.getUTCDate() + 4 - isoDay);
  const isoYear = utc.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(
    ((utc.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7,
  );
  return `${isoYear}-W${String(weekNo).padStart(2, "0")}`;
}

function isoWeekToMondayMs(weekKey: string): number {
  const match = ISO_WEEK_RE.exec(weekKey);
  if (match === null) {
    throw new Error(`Invalid ISO week key: "${weekKey}"`);
  }
  const year = Number(match[1]);
  const week = Number(match[2]);
  // January 4 is always in ISO week 1.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4IsoDay = jan4.getUTCDay() === 0 ? 7 : jan4.getUTCDay();
  const week1Monday = jan4.getTime() - (jan4IsoDay - 1) * MS_PER_DAY;
  return week1Monday + (week - 1) * MS_PER_WEEK;
}

/** Exact integer difference in weeks: toWeek - fromWeek (positive when toWeek is later). */
export function isoWeekDiff(fromWeek: string, toWeek: string): number {
  return Math.round(
    (isoWeekToMondayMs(toWeek) - isoWeekToMondayMs(fromWeek)) / MS_PER_WEEK,
  );
}

function createEmptyRunMeta(): WeekRunMeta {
  return {
    completedCount: 0,
    abortedCount: 0,
    totalKeystrokes: 0,
    correctChars: 0,
    totalActiveMs: 0,
    pauseFilteredActiveMs: 0,
    pausedTransitionCount: 0,
    previewMsSum: 0,
    previewMsCount: 0,
    pollingQuantumSamples: 0,
    pollingQuantumHits: createEmptyPollingHits(),
  };
}

function createEmptyTransitionStats(
  isWordBoundary: boolean,
): TransitionBucketStats {
  return {
    n: 0,
    nZeroIki: 0,
    ikiLogN: 0,
    sumLogIki: 0,
    sumLogIki2: 0,
    sumIkiMs: 0,
    rolloverCount: 0,
    rolloverN: 0,
    sumFlightMs: 0,
    flightN: 0,
    errs: 0,
    nTrans: 0,
    nOmit: 0,
    errRecoveryMs: 0,
    errRecoveryN: 0,
    isWordBoundary,
    unrecoveredErrs: 0,
    nTransALate: 0,
    nOmitSlowBridge: 0,
  };
}

function createEmptyChunkStats(): ChunkBucketStats {
  return {
    n: 0,
    cleanN: 0,
    sumDurationMs: 0,
    errs: 0,
    errRecoveryMs: 0,
    errRecoveryN: 0,
    unrecoveredErrs: 0,
  };
}

type NumericRecord = Record<string, number | boolean>;

/**
 * Adds src * weight into acc field by field (numbers summed, booleans OR'd).
 * Fields missing on either side count as 0, so old buckets stay mergeable.
 */
function addScaled<T extends object>(acc: T, src: T, weight = 1): T {
  const a = acc as NumericRecord;
  for (const [key, val] of Object.entries(src as NumericRecord)) {
    if (typeof val === "number") {
      a[key] = ((a[key] as number | undefined) ?? 0) + val * weight;
    } else if (typeof val === "boolean") {
      a[key] = a[key] === true || val;
    }
  }
  return acc;
}

/** Merges two records of numeric-field objects into a fresh record (keys sorted). */
function mergeRecords<T extends object>(
  a: Record<string, T> | undefined,
  b: Record<string, T> | undefined,
): Record<string, T> {
  const out: Record<string, T> = {};
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  for (const key of Array.from(keys).sort()) {
    const acc = {} as T;
    const va = a?.[key];
    const vb = b?.[key];
    if (va !== undefined) addScaled(acc, va);
    if (vb !== undefined) addScaled(acc, vb);
    out[key] = acc;
  }
  return out;
}

function mergeRunMeta(a: WeekRunMeta, b: WeekRunMeta): WeekRunMeta {
  const hits = createEmptyPollingHits();
  for (const key of POLLING_QUANTUM_CANDIDATES) {
    hits[key] = a.pollingQuantumHits[key] + b.pollingQuantumHits[key];
  }
  return {
    completedCount: a.completedCount + b.completedCount,
    abortedCount: a.abortedCount + b.abortedCount,
    totalKeystrokes: a.totalKeystrokes + b.totalKeystrokes,
    correctChars: a.correctChars + b.correctChars,
    totalActiveMs: a.totalActiveMs + b.totalActiveMs,
    pauseFilteredActiveMs: a.pauseFilteredActiveMs + b.pauseFilteredActiveMs,
    pausedTransitionCount: a.pausedTransitionCount + b.pausedTransitionCount,
    previewMsSum: a.previewMsSum + b.previewMsSum,
    previewMsCount: a.previewMsCount + b.previewMsCount,
    pollingQuantumSamples: a.pollingQuantumSamples + b.pollingQuantumSamples,
    pollingQuantumHits: hits,
  };
}

function mergeWeekBucket(a: WeekBucket, b: WeekBucket): WeekBucket {
  const out: WeekBucket = {
    week: a.week,
    meta: mergeRunMeta(a.meta, b.meta),
    transitions: mergeRecords(a.transitions, b.transitions),
  };
  // Draft 2 fields stay absent when both sides predate them (old caches round-trip unchanged).
  if (a.codePairs !== undefined || b.codePairs !== undefined) {
    out.codePairs = mergeRecords(a.codePairs, b.codePairs);
  }
  if (a.codeToKey !== undefined || b.codeToKey !== undefined) {
    out.codeToKey = mergeRecords(a.codeToKey, b.codeToKey);
  }
  if (a.chunks !== undefined || b.chunks !== undefined) {
    out.chunks = mergeRecords(a.chunks, b.chunks);
  }
  return out;
}

/**
 * Single-word 3-char chunk ending at target position `pos` ("abc", "␣ab", "ab␣"),
 * or null for cross-word ("a␣b"), single-letter-word ("␣a␣") or out-of-range windows.
 */
export function chunkKeyAt(target: string, pos: number): string | null {
  if (pos < 2 || pos >= target.length) return null;
  const a = target.charAt(pos - 2);
  const b = target.charAt(pos - 1);
  const c = target.charAt(pos);
  if (b === " " || (a === " " && c === " ")) return null;
  return formatTransitionChar(a) + b + formatTransitionChar(c);
}

/** Single-word 3-char chunks a word contributes ("abc", "␣ab", "ab␣"; duplicates kept). */
export function wordChunks(word: string): string[] {
  // UTF-16 indexing, matching align.ts's per-character target walk
  const padded = ` ${word} `;
  const out: string[] = [];
  for (let pos = 2; pos < padded.length; pos += 1) {
    const key = chunkKeyAt(padded, pos);
    if (key !== null) out.push(key);
  }
  return out;
}

/** Creates an empty WindowedStats container. */
export function createEmptyStats(): WindowedStats {
  return {
    v: "1.1",
    weeks: {},
  };
}

/**
 * Computes the pause cutoff threshold (ms) for an aligned log:
 * clamp(medianIki * multiple, floorMs, ceilingMs).
 */
export function computePauseCutoffMs(
  medianIkiMs: number | null,
  options?: AccumulateOptions,
): number {
  const multiple =
    options?.pauseCutoffMultiple ?? DEFAULT_PAUSE_CUTOFF_MULTIPLE;
  const floorMs = options?.pauseCutoffFloorMs ?? DEFAULT_PAUSE_CUTOFF_FLOOR_MS;
  const ceilingMs =
    options?.pauseCutoffCeilingMs ?? DEFAULT_PAUSE_CUTOFF_CEILING_MS;

  if (medianIkiMs === null || medianIkiMs <= 0) {
    return ceilingMs;
  }
  return Math.min(ceilingMs, Math.max(floorMs, medianIkiMs * multiple));
}

function accumulateSingleLog(
  aligned: AlignedLog,
  options?: AccumulateOptions,
): WindowedStats {
  const week = toIsoWeekKey(aligned.startedAt);
  const pauseCutoffMs = computePauseCutoffMs(
    aligned.summary.medianIkiMs,
    options,
  );
  const maxRecoveryMs = options?.maxRecoveryMs ?? DEFAULT_MAX_RECOVERY_MS;

  const meta = createEmptyRunMeta();
  if (aligned.aborted) {
    meta.abortedCount = 1;
  } else {
    meta.completedCount = 1;
  }
  meta.correctChars = aligned.summary.correctChars;
  meta.totalActiveMs = aligned.summary.activeDurationMs;
  if (Number.isFinite(aligned.previewMs) && aligned.previewMs >= 0) {
    meta.previewMsSum = aligned.previewMs;
    meta.previewMsCount = 1;
  }

  const transitions: Record<string, TransitionBucketStats> = {};
  const codePairs: Record<string, CodePairBucketStats> = {};
  const codeToKey: Record<string, Record<string, number>> = {};
  const chunks: Record<string, ChunkBucketStats> = {};
  const slowBridgeMs =
    aligned.summary.medianIkiMs !== null
      ? aligned.summary.medianIkiMs * SLOW_BRIDGE_IKI_MULTIPLE
      : Infinity;
  let prevWasCleanChar = false;
  // Last <= 2 contiguous clean (non-recovery) chars, for 3-char chunk durations.
  const cleanRun: { pos: number; t: number; ikiMs: number | null }[] = [];

  for (const ks of aligned.trace) {
    if (ks.kind !== "modifier") {
      meta.totalKeystrokes += 1;
      if (
        ks.ikiMs !== null &&
        ks.ikiMs > 0 &&
        recordPollingSample(meta.pollingQuantumHits, ks.ikiMs)
      ) {
        meta.pollingQuantumSamples += 1;
      }
    }

    if (ks.kind === "modifier") {
      continue;
    }

    if (ks.kind !== "char") {
      prevWasCleanChar = false;
      cleanRun.length = 0;
      continue;
    }

    // No-op char-0 spaces do not advance prevNonMod in align().
    if (ks.targetPos === null && ks.error === null) {
      continue;
    }

    if (ks.key.length === 1 && ks.key.trim() !== "") {
      const keys = (codeToKey[ks.code] ??= {});
      const k = ks.key.toLowerCase();
      keys[k] = (keys[k] ?? 0) + 1;
    }

    const prevClean = prevWasCleanChar;
    const isCurrentClean = ks.error === null && !ks.wasDeleted;
    prevWasCleanChar = isCurrentClean;

    const pos = ks.targetPos;
    let chunkDurationMs: number | null = null;
    if (isCurrentClean && !ks.isRecovery && pos !== null) {
      const p1 = cleanRun[cleanRun.length - 1];
      const p2 = cleanRun[cleanRun.length - 2];
      if (
        p1 !== undefined &&
        p2 !== undefined &&
        p1.pos === pos - 1 &&
        p2.pos === pos - 2 &&
        p1.ikiMs !== null &&
        p1.ikiMs <= pauseCutoffMs
      ) {
        chunkDurationMs = ks.t - p2.t;
      }
      cleanRun.push({ pos, t: ks.t, ikiMs: ks.ikiMs });
      if (cleanRun.length > 2) cleanRun.shift();
    } else {
      cleanRun.length = 0;
    }

    if (ks.transition === null || ks.ikiMs === null) {
      continue;
    }
    // Recovery keystrokes and rolled-back non-error chars are priced into errRecoveryMs.
    if (ks.isRecovery || (ks.wasDeleted && ks.error === null)) {
      continue;
    }

    // Pause-filter outlier IKIs before accumulating timing moments.
    if (ks.ikiMs > pauseCutoffMs) {
      meta.pausedTransitionCount += 1;
      continue;
    }

    let entry = transitions[ks.transition];
    if (entry === undefined) {
      entry = createEmptyTransitionStats(ks.isWordBoundary);
      transitions[ks.transition] = entry;
    }

    entry.n += 1;
    entry.sumIkiMs += ks.ikiMs;
    meta.pauseFilteredActiveMs += ks.ikiMs;

    // Strictly guard ikiMs > 0 before Math.log so same-poll-tick chords (ikiMs === 0)
    // can never poison moments with -Infinity or NaN.
    if (ks.ikiMs > 0) {
      const logIki = Math.log(ks.ikiMs);
      entry.ikiLogN += 1;
      entry.sumLogIki += logIki;
      entry.sumLogIki2 += logIki * logIki;
    } else if (ks.ikiMs === 0) {
      entry.nZeroIki += 1;
    }

    // Only measure physical rollover/flight on clean keystroke pairs so wrong
    // keys (e.g. Space skipping a double-letter 'e') never fabricate rollovers
    // for impossible same-key / SFB transitions.
    if (ks.error === null && prevClean) {
      // Directed physical pair (D->E and E->D are distinct: alt-fingering is directional).
      // Same-key pairs (L->L) are kept for the double-letter flight floor.
      let pair: CodePairBucketStats | undefined;
      if (ks.prevCode !== null) {
        const pairKey = `${ks.prevCode}->${ks.code}`;
        pair = codePairs[pairKey] ??= {
          n: 0,
          rolloverCount: 0,
          rolloverN: 0,
          sumFlightMs: 0,
          flightN: 0,
        };
        pair.n += 1;
      }
      if (ks.overlapMs !== null) {
        entry.rolloverN += 1;
        if (pair !== undefined) pair.rolloverN += 1;
        if (ks.overlapMs > 0) {
          entry.rolloverCount += 1;
          if (pair !== undefined) pair.rolloverCount += 1;
        }
      }

      if (ks.flightMs !== null) {
        entry.flightN += 1;
        entry.sumFlightMs += ks.flightMs;
        if (pair !== undefined) {
          pair.flightN += 1;
          pair.sumFlightMs += ks.flightMs;
        }
      }
    }

    const chunkKey = pos !== null ? chunkKeyAt(aligned.target, pos) : null;
    const chunk =
      chunkKey !== null ? (chunks[chunkKey] ??= createEmptyChunkStats()) : null;
    if (chunk !== null) {
      chunk.n += 1;
      if (chunkDurationMs !== null) {
        chunk.cleanN += 1;
        chunk.sumDurationMs += chunkDurationMs;
      }
    }

    if (ks.error !== null) {
      entry.errs += 1;
      if (chunk !== null) chunk.errs += 1;
      if (ks.error === "transpose") {
        entry.nTrans += 1;
        if (ks.transposeCause === "a_late") {
          entry.nTransALate = (entry.nTransALate ?? 0) + 1;
        }
      } else if (ks.error === "skip" || ks.error === "skipped_space") {
        entry.nOmit += 1;
        if (ks.bridgeIkiMs !== null && ks.bridgeIkiMs >= slowBridgeMs) {
          entry.nOmitSlowBridge = (entry.nOmitSlowBridge ?? 0) + 1;
        }
      }
      if (
        ks.errRecoveryMs !== null &&
        ks.errRecoveryMs > 0 &&
        ks.errRecoveryMs <= maxRecoveryMs
      ) {
        entry.errRecoveryMs += ks.errRecoveryMs;
        entry.errRecoveryN += 1;
        if (chunk !== null) {
          chunk.errRecoveryMs += ks.errRecoveryMs;
          chunk.errRecoveryN += 1;
        }
        meta.pauseFilteredActiveMs += ks.errRecoveryMs;
      } else if (ks.errRecoveryMs === null && !ks.wasDeleted) {
        // Never fixed; word-deleted errors are excluded so they are never double-counted.
        entry.unrecoveredErrs = (entry.unrecoveredErrs ?? 0) + 1;
        if (chunk !== null) chunk.unrecoveredErrs += 1;
      }
    }

    entry.isWordBoundary = entry.isWordBoundary || ks.isWordBoundary;
  }

  return {
    v: "1.1",
    weeks: {
      [week]: {
        week,
        meta,
        transitions,
        codePairs,
        codeToKey,
        chunks,
      },
    },
  };
}

/**
 * Pure, associative, commutative merge of two WindowedStats instances.
 * Never mutates either input.
 */
export function mergeStats(a: WindowedStats, b: WindowedStats): WindowedStats {
  const weekKeys = Array.from(
    new Set([...Object.keys(a.weeks), ...Object.keys(b.weeks)]),
  ).sort();
  const weeks: Record<string, WeekBucket> = {};

  for (const week of weekKeys) {
    const wa = a.weeks[week];
    const wb = b.weeks[week];
    const base = wa ?? wb;
    if (base === undefined) continue;
    weeks[week] = mergeWeekBucket(
      base,
      wa !== undefined && wb !== undefined
        ? wb
        : {
            week: base.week,
            meta: createEmptyRunMeta(),
            transitions: {},
          },
    );
  }

  return {
    v: "1.1",
    weeks,
  };
}

/**
 * Purely accumulates one AlignedLog into an optional existing WindowedStats.
 * Does not mutate `existing`. Skips "drill" and "cold_check" logs so they
 * never contaminate Test-mode baselines or diagnostics.
 */
export function accumulate(
  aligned: AlignedLog,
  existing?: WindowedStats,
  options?: AccumulateOptions,
): WindowedStats {
  if (
    aligned.settings.source === "drill" ||
    aligned.settings.source === "cold_check"
  ) {
    return existing ?? createEmptyStats();
  }
  const delta = accumulateSingleLog(aligned, options);
  if (existing === undefined) {
    return delta;
  }
  return mergeStats(existing, delta);
}

/**
 * Collapses ISO-week buckets into a single recency-weighted view using
 * exponential decay across weeks: weight = 0.5^(ageWeeks / halfLifeWeeks).
 * Unweighted sample counts (rawN, rawErrs) and run totals are preserved for
 * confidence estimation and summary display.
 */
export function collapseWindowedStats(
  stats: WindowedStats,
  options?: CollapseOptions,
): CollapsedStats {
  const halfLifeWeeks = options?.halfLifeWeeks ?? DEFAULT_DECAY_HALF_LIFE_WEEKS;
  const weekKeys = Object.keys(stats.weeks).sort();

  if (weekKeys.length === 0) {
    return {
      referenceWeek: options?.referenceWeek ?? null,
      halfLifeWeeks,
      completedCount: 0,
      abortedCount: 0,
      totalKeystrokes: 0,
      correctChars: 0,
      totalActiveMs: 0,
      pauseFilteredActiveMs: 0,
      pausedTransitionCount: 0,
      meanPreviewMs: null,
      estimatedPollingQuantumMs: null,
      transitions: {},
      codePairs: {},
      codeToKey: {},
      chunks: {},
    };
  }

  const latestWeek = weekKeys[weekKeys.length - 1] ?? null;
  const referenceWeek =
    options?.referenceWeek ??
    (options?.referenceTimeMs !== undefined
      ? toIsoWeekKey(options.referenceTimeMs)
      : latestWeek);

  let completedCount = 0;
  let abortedCount = 0;
  let totalKeystrokes = 0;
  let correctChars = 0;
  let totalActiveMs = 0;
  let pauseFilteredActiveMs = 0;
  let pausedTransitionCount = 0;
  let weightedPreviewSum = 0;
  let weightedPreviewCount = 0;
  let pollingSamples = 0;
  const pollingHits = createEmptyPollingHits();

  const transitions: Record<string, CollapsedTransitionStats> = {};
  const codePairs: Record<string, CodePairBucketStats> = {};
  const codeToKey: Record<string, Record<string, number>> = {};
  const chunks: Record<string, CollapsedChunkStats> = {};

  for (const weekKey of weekKeys) {
    const bucket = stats.weeks[weekKey];
    if (bucket === undefined) {
      continue;
    }

    const ageWeeks =
      referenceWeek !== null
        ? Math.max(0, isoWeekDiff(weekKey, referenceWeek))
        : 0;
    const weight =
      halfLifeWeeks > 0 ? Math.pow(0.5, ageWeeks / halfLifeWeeks) : 1;

    completedCount += bucket.meta.completedCount;
    abortedCount += bucket.meta.abortedCount;
    totalKeystrokes += bucket.meta.totalKeystrokes;
    correctChars += bucket.meta.correctChars;
    totalActiveMs += bucket.meta.totalActiveMs;
    pauseFilteredActiveMs += bucket.meta.pauseFilteredActiveMs;
    pausedTransitionCount += bucket.meta.pausedTransitionCount;

    weightedPreviewSum += bucket.meta.previewMsSum * weight;
    weightedPreviewCount += bucket.meta.previewMsCount * weight;

    pollingSamples += bucket.meta.pollingQuantumSamples;
    for (const candidate of POLLING_QUANTUM_CANDIDATES) {
      pollingHits[candidate] += bucket.meta.pollingQuantumHits[candidate];
    }

    for (const [tKey, tStats] of Object.entries(bucket.transitions)) {
      const acc = (transitions[tKey] ??= {
        ...createEmptyTransitionStats(tStats.isWordBoundary),
        rawN: 0,
        rawErrs: 0,
      });
      addScaled<TransitionBucketStats>(acc, tStats, weight);
      acc.rawN += tStats.n;
      acc.rawErrs += tStats.errs;
    }
    for (const [key, pair] of Object.entries(bucket.codePairs ?? {})) {
      addScaled(
        (codePairs[key] ??= {
          n: 0,
          rolloverCount: 0,
          rolloverN: 0,
          sumFlightMs: 0,
          flightN: 0,
        }),
        pair,
        weight,
      );
    }
    for (const [code, keys] of Object.entries(bucket.codeToKey ?? {})) {
      addScaled((codeToKey[code] ??= {}), keys);
    }
    for (const [key, chunk] of Object.entries(bucket.chunks ?? {})) {
      const acc = (chunks[key] ??= {
        ...createEmptyChunkStats(),
        rawN: 0,
        rawCleanN: 0,
      });
      addScaled<ChunkBucketStats>(acc, chunk, weight);
      acc.rawN += chunk.n;
      acc.rawCleanN += chunk.cleanN;
    }
  }

  return {
    referenceWeek,
    halfLifeWeeks,
    completedCount,
    abortedCount,
    totalKeystrokes,
    correctChars,
    totalActiveMs,
    pauseFilteredActiveMs,
    pausedTransitionCount,
    meanPreviewMs:
      weightedPreviewCount > 0
        ? weightedPreviewSum / weightedPreviewCount
        : null,
    estimatedPollingQuantumMs: estimatePollingQuantumFromHits(
      pollingSamples,
      pollingHits,
    ),
    transitions,
    codePairs,
    codeToKey,
    chunks,
  };
}

/** Same-key pairs need this many flight samples to inform the double-letter floor. */
export const DOUBLE_LETTER_MIN_SAMPLES = 5;

/**
 * F_0: the user's release-to-press floor when one finger repeats one key
 * ("ll", "ee"), i.e. switch release latency plus finger lift with zero travel.
 * Sample-weighted median over same-key pairs' mean positive gaps, or null when
 * no same-key pair has enough samples.
 */
export function computeDoubleLetterFloorMs(
  codePairs: Readonly<Record<string, CodePairBucketStats>>,
): number | null {
  const gaps: { ms: number; n: number }[] = [];
  let totalN = 0;
  for (const [key, pair] of Object.entries(codePairs)) {
    const [from, to] = key.split("->");
    if (from !== to || pair.flightN < DOUBLE_LETTER_MIN_SAMPLES) continue;
    const ms = pair.sumFlightMs / pair.flightN;
    if (ms <= 0) continue;
    gaps.push({ ms, n: pair.flightN });
    totalN += pair.flightN;
  }
  gaps.sort((a, b) => a.ms - b.ms);
  let seen = 0;
  for (const [i, gap] of gaps.entries()) {
    seen += gap.n;
    const next = gaps[i + 1];
    // exact half split: average the two middle gaps, like an even-length median
    if (seen === totalN / 2 && next !== undefined) {
      return round2((gap.ms + next.ms) / 2);
    }
    if (seen > totalN / 2) return round2(gap.ms);
  }
  return null;
}
