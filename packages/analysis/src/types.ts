export type Platform = "mac" | "win" | "linux" | "other";

export type LogSource = "free" | "assessment" | "drill" | "cold_check";

export type GoalKind = "peak" | "sustained";

export type LogSettingsV1_1 = {
  stopOnError: string | boolean;
  blindMode: boolean;
  lazyMode: boolean;
  emulatedLayout: string | null;
  source: LogSource;
};

export type GoalSpec = {
  id?: string;
  mode: string;
  mode2: string | number;
  language: string;
  wordlistHash?: string;
  punctuation?: boolean;
  numbers?: boolean;
  layout?: string;
  targetWpm?: number;
  kind: GoalKind;
};

export type AdaptiveKind = "adaptive" | "probe";

/** Invisible adaptive word-selection metadata (absent = plain "free" run). */
export type AdaptiveTestMeta = {
  kind: AdaptiveKind;
  policyVersion: string;
  /** Exact per-word roll probability used (0 for "probe"); needed for off-policy/IPS analysis. */
  p: number;
  /** Targeted transitions, e.g. ["th", "␣e", "e␣"]. */
  targets?: string[];
};

export type KeyEventV1_1 = {
  /** Press time in ms since first keydown, 0.1 ms resolution, from event.timeStamp. */
  t: number;
  /** Hold duration (keyup - keydown) in ms at 0.1 ms resolution, or null if keyup was not observed. */
  d: number | null;
  /** Physical KeyboardEvent.code (e.g. "KeyT", "Space", "Backspace", "ShiftLeft"). */
  code: string;
  /** Produced key / post-emulation character (e.g. "t", " ", "Backspace", "Shift"). */
  key: string;
  /** Optional auto-repeat flag (present for held Backspace repeats; regular/modifier repeats are dropped). */
  repeat?: boolean;
};

export type RawLogV1_1 = {
  v: "1.1";
  /** Client-generated ULID. */
  logId: string;
  /** Saved result ID when a completed test has a persisted result. */
  resultId?: string;
  /** True for aborted/restarted runs (captured locally when >= 3 keys; uploaded to R2 like completed runs). */
  aborted: boolean;
  /** Optional ms since first keydown when abort/Tab/Esc triggered (from event.timeStamp). */
  abortedAt?: number;
  /** Test start wall-clock timestamp (epoch ms). */
  startedAt: number;
  /** Application version string. */
  appVersion: string;
  /** Always "event.timeStamp" (never performance.now()). */
  clock: "event.timeStamp";
  /** Milliseconds from words rendered to first keypress. */
  previewMs: number;
  /** Host platform for deterministic word-delete alignment. */
  platform: Platform;
  /** Test settings active during capture. */
  settings: LogSettingsV1_1;
  /** Structured goal specification. */
  goal: GoalSpec;
  /** Exact target text shown (including >= 2 lookahead words past last attempted in timed/aborted runs). */
  target: string;
  /** Ordered raw key events. */
  events: KeyEventV1_1[];
  /** Adaptive word-selection metadata; undefined = "free". */
  adaptive?: AdaptiveTestMeta;
};

export type KeystrokeKind =
  | "char"
  | "backspace"
  | "word_delete"
  | "modifier"
  | "other";

export type ErrorKind =
  | "sub"
  | "ins"
  | "extra"
  | "skip"
  | "transpose"
  | "skipped_space";

export type TransposeCause = "a_late" | "b_early" | "ambiguous";

export type AlignedKeystroke = {
  /** Index in RawLogV1_1.events (0-based) for clickable raw trace inspection. */
  eventIndex: number;
  /** Press time in ms since first keydown. */
  t: number;
  /** Hold duration in ms, or null if keyup was unseen. */
  d: number | null;
  /** Physical key code. */
  code: string;
  /** Produced character or key name. */
  key: string;
  /** Event classification. */
  kind: KeystrokeKind;
  /** Inter-keystroke interval from previous non-modifier keydown (ms); may be 0 on same-poll-tick chords. */
  ikiMs: number | null;
  /** Key rollover overlap: prev.d - ikiMs when prev.d is known (positive = overlap). */
  overlapMs: number | null;
  /** Flight time: ikiMs - prev.d when prev.d is known (negative = overlap). */
  flightMs: number | null;
  /** Physical code of the previous non-modifier key, if any. */
  prevCode: string | null;
  /** Zero-based character offset into log.target (null for modifiers/edits/extra). */
  targetPos: number | null;
  /** Zero-based word index in log.target. */
  wordIndex: number | null;
  /** Expected character at this position, if applicable. */
  expected: string | null;
  /** Target transition key (e.g. "th", "␣t", "e␣"), or null when not a transition. */
  transition: string | null;
  /** True when transition crosses a word boundary (space -> word-initial or word-final -> space). */
  isWordBoundary: boolean;
  /** Error classification if this keystroke introduced an error. */
  error: ErrorKind | null;
  /** Omitted target character when error is "skip" or "skipped_space", else null. */
  omittedChar: string | null;
  /** IKI (ms) bridging directly across an omitted character (non-null on omissions). */
  bridgeIkiMs: number | null;
  /** Time between the two swapped keys t(second) - t(first) on adjacent transpositions (ms). */
  intraSwapIkiMs: number | null;
  /** Kinematic cause on adjacent transpositions: whether target 'a' arrived late or 'b' arrived early. */
  transposeCause: TransposeCause | null;
  /**
   * Recovery duration (ms) from this error press until typing cleanly recovers
   * past the mistake via Backspace / word-delete / stop-on-error retype.
   * Non-null only on the error event that triggered a completed recovery.
   */
  errRecoveryMs: number | null;
  /** True for Backspace, word-delete, and retyped recovery characters whose time is already priced in errRecoveryMs. */
  isRecovery: boolean;
  /** True when a later Backspace or word-delete removed this character from the buffer. */
  wasDeleted: boolean;
};

export type AlignedLogSummary = {
  totalEvents: number;
  typedChars: number;
  correctChars: number;
  errorCount: number;
  backspaceCount: number;
  wordDeleteCount: number;
  activeDurationMs: number;
  medianIkiMs: number | null;
  rolloverCount: number;
  rolloverEligibleCount: number;
  attemptedWords: number;
  totalTargetWords: number;
  estimatedPollingQuantumMs: number | null;
};

export type AlignedLog = {
  logId: string;
  resultId?: string;
  aborted: boolean;
  abortedAt?: number;
  startedAt: number;
  previewMs: number;
  platform: Platform;
  settings: LogSettingsV1_1;
  goal: GoalSpec;
  target: string;
  trace: AlignedKeystroke[];
  summary: AlignedLogSummary;
};

export type TransitionBucketStats = {
  /** Number of non-paused, non-recovery transition attempts (includes ikiMs === 0). */
  n: number;
  /** Count of USB/browser poll-frame ties where ikiMs === 0. */
  nZeroIki: number;
  /** Number of observations with ikiMs > 0 included in log-IKI moments. */
  ikiLogN: number;
  /** Sum of ln(ikiMs) for observations with ikiMs > 0. */
  sumLogIki: number;
  /** Sum of ln(ikiMs)^2 for observations with ikiMs > 0. */
  sumLogIki2: number;
  /** Sum of raw ikiMs for non-paused observations (includes ikiMs === 0). */
  sumIkiMs: number;
  /** Count of observations with overlapMs > 0. */
  rolloverCount: number;
  /** Count of observations where overlapMs !== null (excludes d === null). */
  rolloverN: number;
  /** Sum of flightMs where flightMs !== null. */
  sumFlightMs: number;
  /** Count of observations where flightMs !== null (excludes d === null). */
  flightN: number;
  /** Total error count attributed to this transition. */
  errs: number;
  /** Transposition error count attributed to this transition. */
  nTrans: number;
  /** Omission ("skip" / "skipped_space") error count attributed to this transition. */
  nOmit: number;
  /** Total recovery duration (ms) attributed to errors on this transition. */
  errRecoveryMs: number;
  /** Count of completed error recoveries attributed to this transition. */
  errRecoveryN: number;
  /** True when this transition crosses a word boundary. */
  isWordBoundary: boolean;
  /** Draft 2: errors neither recovered (errRecoveryMs === null) nor deleted (missing = 0). */
  unrecoveredErrs?: number;
  /** Draft 2: transpositions where target 'a' arrived late (upstream drag; missing = 0). */
  nTransALate?: number;
  /** Draft 2: omissions whose bridge IKI >= 1.65x the log's median IKI (light tap / skip; missing = 0). */
  nOmitSlowBridge?: number;
};

/** Directed physical key pair kinematics, keyed "<prevCode>-><currCode>" (clean pairs only). */
export type CodePairBucketStats = {
  n: number;
  rolloverCount: number;
  rolloverN: number;
  sumFlightMs: number;
  flightN: number;
};

/** Single-word 3-char motor chunk ("abc", "␣ab", "ab␣"). */
export type ChunkBucketStats = {
  n: number;
  cleanN: number;
  /** Sum of clean 2-step durations t[k] - t[k-2] (both steps pause-filtered). */
  sumDurationMs: number;
  errs: number;
  errRecoveryMs: number;
  errRecoveryN: number;
  unrecoveredErrs: number;
};

export type PollingQuantumCandidate =
  | "0.1"
  | "0.5"
  | "1"
  | "2"
  | "4"
  | "8"
  | "16.7";

export type WeekRunMeta = {
  completedCount: number;
  abortedCount: number;
  totalKeystrokes: number;
  correctChars: number;
  totalActiveMs: number;
  pauseFilteredActiveMs: number;
  pausedTransitionCount: number;
  previewMsSum: number;
  previewMsCount: number;
  pollingQuantumSamples: number;
  pollingQuantumHits: Record<PollingQuantumCandidate, number>;
};

export type WeekBucket = {
  week: string;
  meta: WeekRunMeta;
  transitions: Record<string, TransitionBucketStats>;
  /** Draft 2: directed physical key pairs "KeyD->KeyE" (missing = {}). */
  codePairs?: Record<string, CodePairBucketStats>;
  /** Draft 2: observed produced lowercase key counts per physical code (missing = {}). */
  codeToKey?: Record<string, Record<string, number>>;
  /** Draft 2: single-word 3-char chunks (missing = {}). */
  chunks?: Record<string, ChunkBucketStats>;
};

export type WindowedStats = {
  v: "1.1";
  /** Map from ISO week key ("YYYY-Www") to weekly bucket. */
  weeks: Record<string, WeekBucket>;
};

export type AccumulateOptions = {
  pauseCutoffMultiple?: number;
  pauseCutoffFloorMs?: number;
  pauseCutoffCeilingMs?: number;
  maxRecoveryMs?: number;
};

export type CollapseOptions = {
  /** Exponential decay half-life in weeks (default 4). */
  halfLifeWeeks?: number;
  /** Reference ISO week ("YYYY-Www"); defaults to latest week present in stats. */
  referenceWeek?: string;
  /** Alternative to referenceWeek: epoch ms used to derive reference ISO week. */
  referenceTimeMs?: number;
};

export type CollapsedTransitionStats = TransitionBucketStats & {
  /** Unweighted observation count across all weeks (for sample-size confidence). */
  rawN: number;
  /** Unweighted error count across all weeks. */
  rawErrs: number;
};

export type CollapsedStats = {
  referenceWeek: string | null;
  halfLifeWeeks: number;
  completedCount: number;
  abortedCount: number;
  totalKeystrokes: number;
  correctChars: number;
  totalActiveMs: number;
  pauseFilteredActiveMs: number;
  pausedTransitionCount: number;
  meanPreviewMs: number | null;
  estimatedPollingQuantumMs: number | null;
  transitions: Record<string, CollapsedTransitionStats>;
  /** Recency-weighted directed physical key pairs. */
  codePairs: Record<string, CodePairBucketStats>;
  /** Unweighted observed key counts per physical code. */
  codeToKey: Record<string, Record<string, number>>;
  /** Recency-weighted 3-char chunks plus unweighted raw counts. */
  chunks: Record<string, CollapsedChunkStats>;
};

export type CollapsedChunkStats = ChunkBucketStats & {
  rawN: number;
  rawCleanN: number;
};

export type BiomechanicalClass =
  | "hand-alt"
  | "same-hand-roll"
  | "same-finger"
  | "word-boundary"
  | "other";

export type ClassificationSource = "empirical" | "geometry" | "fallback";

export type ConfidenceLevel = "low" | "medium" | "high";

export type FeatureKind = "bigram" | "boundary" | "chunk";

/** UI labels: Same-finger hop, Rollover race, Upstream drag, Word-boundary race, Light tap / skip, Hesitation. */
export type PrimaryCause =
  | "hop"
  | "rollover_race"
  | "upstream_drag"
  | "boundary_race"
  | "skip"
  | "hesitation";

/** Draft 3 seam: peer frontier ceilings per feature (unused in Draft 2). */
export type PeerFrontierPrior = {
  version: string;
  ceilingsMs: Record<string, number>;
};

export type BottleneckItem = {
  /** Feature key: bigram/boundary transition ("th", "␣t", "e␣") or 3-char chunk ("ing", "␣th"). */
  transition: string;
  /** True for word-boundary transitions, false for intra-word transitions. */
  isWordBoundary: boolean;
  /** Biomechanical grouping used for Tier 1 self-ceiling comparison. */
  biomechanicalClass: BiomechanicalClass;
  /** Whether biomechanicalClass was inferred empirically from overlap/flight or fell back to QWERTY geometry/other. */
  classificationSource: ClassificationSource;
  /** Unweighted observation count across all weeks. */
  rawN: number;
  /** Recency-weighted observation count. */
  weightedN: number;
  /** Recency-weighted mean IKI (ms). */
  meanIkiMs: number;
  /** Geometric mean IKI (ms) from positive-IKI log moments, or null if ikiLogN === 0. */
  geometricMeanIkiMs: number | null;
  /** Recency-weighted error rate P(err) in [0, 1]. */
  errorRate: number;
  /** Recency-weighted mean error recovery cost E[recoveryMs] when errors are recovered. */
  meanRecoveryMs: number;
  /** Effective transition cost: E[IKI] + P(err) * E[recoveryMs]. */
  effectiveCostMs: number;
  /** Tier 1 self-ceiling benchmark for this transition's biomechanical class (ms). */
  ceilingMs: number;
  /** Excess cost above self-ceiling: max(0, effectiveCostMs - ceilingMs). */
  slackMs: number;
  /** Normalized frequency share in [0, 1] (goal wordlist or empirical). */
  frequencyShare: number;
  /** Rollover ratio in [0, 1], or null if no hold durations were observed. */
  rolloverRatio: number | null;
  /** Mean flight time (ms), or null if no hold durations were observed. */
  meanFlightMs: number | null;
  /** Estimated ms saved per standard 5-char word if this transition reached self-ceiling. */
  msPerWordSaved: number;
  /** Point estimate of WPM gained if this transition reached self-ceiling. */
  estimatedWpmGain: number;
  /** Lower bound of uncertainty band on estimatedWpmGain (wider at low sample counts). */
  wpmGainLow: number;
  /** Upper bound of uncertainty band on estimatedWpmGain (wider at low sample counts). */
  wpmGainHigh: number;
  /** Sample-size confidence indicator. */
  confidence: ConfidenceLevel;
  featureKind?: FeatureKind;
  primaryCause?: PrimaryCause;
  /** Chunks only: chunkMeanDurationMs - (abMeanIkiMs + bcMeanIkiMs). */
  superAdditiveMs?: number;
  /** Chunks only: max(0, chunkErrRate - (1 - (1 - errAB) * (1 - errBC))); priced at the imputed recovery cost. */
  excessErrorRate?: number;
  /** Recency-weighted unrecovered (never fixed) error count. */
  unrecoveredErrs?: number;
};

export type AttributeOptions = {
  /** Recency decay options passed to collapseWindowedStats. */
  collapse?: CollapseOptions;
  /** Optional goal wordlist (words array) used to weight transitions by goal frequency. */
  wordlist?: string[];
  /** Optional precomputed transition frequencies/weights map (takes precedence over wordlist). */
  wordlistFrequencies?: Record<string, number>;
  /** Override keyboard layout name for biomechanical classification (defaults to goal.layout ?? "qwerty"). */
  layout?: string | null;
  /** Percentile in (0, 1) for Tier 1 self-ceiling (default 0.10 = 10th percentile). */
  ceilingPercentile?: number;
  /** Minimum unweighted samples for a transition to inform the self-ceiling (default 3, falls back to 1). */
  minSamplesForCeiling?: number;
  /** Minimum distinct transitions in a biomechanical class before falling back to overall ceiling (default 5). */
  minClassTransitions?: number;
  /** Minimum clean rollover/flight samples before empirical IND/SHR/SFB inference overrides QWERTY geometry (default 10). */
  minEmpiricalSamples?: number;
  /** Maximum number of ranked bottlenecks returned (default 50). */
  limit?: number;
  /** Draft 3 seam; ignored in Draft 2. */
  peerFrontierPrior?: PeerFrontierPrior | null;
};

export type OverallDiagnostics = {
  completedTests: number;
  abortedTests: number;
  totalKeystrokes: number;
  totalTransitions: number;
  overallRolloverRatio: number | null;
  meanFlightMs: number | null;
  medianWpm: number | null;
  trimmedWpm: number | null;
  meanPreviewMs: number | null;
  estimatedPollingQuantumMs: number | null;
  overallConfidence: ConfidenceLevel;
  wordBoundaryShare: number;
  intraWordShare: number;
  overallCeilingMs: number | null;
  classCeilingsMs: Partial<Record<BiomechanicalClass, number>>;
  bottlenecks: BottleneckItem[];
  /** Median meanIkiMs across word-end ("c␣") transitions, or null if none. */
  wordEndMedianMs: number | null;
  /** Median meanIkiMs across word-start ("␣c") transitions, or null if none. */
  wordStartMedianMs: number | null;
};

export type ValidationIssue = {
  path: string;
  message: string;
};

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };
