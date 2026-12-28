import type { EmpiricalFingerGraph } from "../fingerGraph";
import type { AlignedKeystroke, AlignedLog, ErrorKind } from "../types";
import { DEFAULT_ADAPTIVE_POLICY, type AdaptivePolicyConfig } from "./policy";

export type InsightGateState = {
  pauseEnabled: boolean;
  lastShownAt: number | null;
  shownThisSession: number;
  /** feature -> dismissedAtMs; muted for insightDismissTtlMs. Record shown features here too for show-once. */
  dismissedFeatures: Record<string, number>;
};

export type MotorInsightCandidate = {
  kind: "session_repeat_error" | "directional_collision";
  /** Transition / chunk ("ld"), word fallback, or physical pair "KeyD->KeyE". */
  feature: string;
  /** Crisp 1-line diagnosis, e.g. `"should" — 'd' fired early on l→d`. */
  headline: string;
  detail: string;
  word?: string;
  sourceLogId?: string;
};

export type InsightTriggerInput = {
  now: number;
  isPersonalBest: boolean;
  isHotStreak: boolean;
  /** This session's aligned logs, oldest -> newest. */
  recentSessionLogs: readonly AlignedLog[];
  fingerGraph: EmpiricalFingerGraph | null;
  gateState: InsightGateState;
  policy?: AdaptivePolicyConfig;
};

const ERROR_PHRASE: Record<ErrorKind, string> = {
  sub: "wrong key",
  ins: "extra key",
  extra: "overtyped",
  skip: "skipped a letter",
  transpose: "swapped letters",
  skipped_space: "ran the space",
};

const arrow = (transition: string): string => Array.from(transition).join("→");
const keyLabel = (code: string): string => code.replace(/^(Key|Digit)/, "");

function slipPhrase(k: AlignedKeystroke): string {
  const tr = k.transition ?? "";
  const [a, b] = Array.from(tr);
  if (k.error === "transpose" && a !== undefined && b !== undefined) {
    if (k.transposeCause === "b_early") {
      return `'${b}' fired early on ${arrow(tr)}`;
    }
    if (k.transposeCause === "a_late") {
      return `'${a}' landed late on ${arrow(tr)}`;
    }
  }
  const what = k.error !== null ? ERROR_PHRASE[k.error] : "aborted";
  return tr !== "" ? `${what} on ${arrow(tr)}` : what;
}

type Tally = { count: number; last: AlignedKeystroke | null; logId: string };

/**
 * Deterministic, rare motor-insight trigger for the Tab-gated popup. Returns
 * null unless every anti-tilt gate passes (pause enabled, no PB / hot streak,
 * 15 min cooldown, <= 2 per session, feature not dismissed). Then, in order:
 * a word (or transition) with >= 3 errors/aborts this session, else the
 * highest-tax high-confidence directional (>= 0.3 WPM) or finger (>= 0.5 WPM)
 * collision.
 */
export function evaluateInsightTrigger(
  input: InsightTriggerInput,
): MotorInsightCandidate | null {
  const policy = input.policy ?? DEFAULT_ADAPTIVE_POLICY;
  const { now, gateState: gate } = input;
  if (!gate.pauseEnabled || input.isPersonalBest || input.isHotStreak) {
    return null;
  }
  if (
    gate.lastShownAt !== null &&
    now - gate.lastShownAt < policy.insightCooldownMs
  ) {
    return null;
  }
  if (gate.shownThisSession >= policy.insightMaxPerSession) return null;
  const muted = (feature: string): boolean => {
    const at = gate.dismissedFeatures[feature];
    return at !== undefined && now - at < policy.insightDismissTtlMs;
  };

  return (
    repeatErrorInsight(input.recentSessionLogs, policy, muted) ??
    collisionInsight(input.fingerGraph, policy, muted)
  );
}

function repeatErrorInsight(
  logs: readonly AlignedLog[],
  policy: AdaptivePolicyConfig,
  muted: (feature: string) => boolean,
): MotorInsightCandidate | null {
  // word -> slips; one count per (log, word occurrence)
  const words = new Map<
    string,
    Tally & { byTransition: Map<string, number> }
  >();
  const transitions = new Map<string, Tally>();
  for (const log of logs) {
    const targetWords = log.target.split(" ");
    const hit = new Map<number, AlignedKeystroke | null>();
    for (const k of log.trace) {
      if (k.error === null || k.wordIndex === null) continue;
      hit.set(k.wordIndex, k);
      if (k.transition !== null) {
        const t = transitions.get(k.transition) ?? {
          count: 0,
          last: null,
          logId: log.logId,
        };
        transitions.set(k.transition, {
          count: t.count + 1,
          last: k,
          logId: log.logId,
        });
      }
    }
    if (log.aborted) {
      let lastWord: number | null = null;
      for (const k of log.trace) {
        if (k.wordIndex !== null) lastWord = k.wordIndex;
      }
      if (lastWord !== null && !hit.has(lastWord)) {
        hit.set(lastWord, null);
      }
    }
    for (const [wi, k] of hit) {
      const word = targetWords[wi];
      if (word === undefined || word === "") continue;
      const w = words.get(word) ?? {
        count: 0,
        last: null,
        logId: log.logId,
        byTransition: new Map<string, number>(),
      };
      w.count += 1;
      w.logId = log.logId;
      if (k !== null) {
        w.last = k;
        if (k.transition !== null) {
          w.byTransition.set(
            k.transition,
            (w.byTransition.get(k.transition) ?? 0) + 1,
          );
        }
      }
      words.set(word, w);
    }
  }

  let best: MotorInsightCandidate | null = null;
  let bestCount = 0;
  for (const [word, w] of words) {
    if (w.count < policy.insightRepeatErrorMin || w.count <= bestCount) {
      continue;
    }
    let feature = word;
    let top = 0;
    for (const [tr, n] of w.byTransition) {
      if (n > top) [feature, top] = [tr, n];
    }
    if (muted(feature) || muted(word)) continue;
    bestCount = w.count;
    best = {
      kind: "session_repeat_error",
      feature,
      headline:
        w.last !== null
          ? `"${word}" — ${slipPhrase(w.last)}`
          : `"${word}" keeps stopping you`,
      detail: `${w.count} slips on "${word}" this session. Slow the first pass through it; speed comes back once the order is clean.`,
      word,
      sourceLogId: w.logId,
    };
  }
  if (best !== null) return best;

  for (const [tr, t] of transitions) {
    if (t.count < policy.insightRepeatErrorMin || t.count <= bestCount) {
      continue;
    }
    if (muted(tr) || t.last === null) continue;
    bestCount = t.count;
    best = {
      kind: "session_repeat_error",
      feature: tr,
      headline: `${arrow(tr)} — ${slipPhrase(t.last)}`,
      detail: `${t.count} slips on ${arrow(tr)} this session, across different words.`,
      sourceLogId: t.logId,
    };
  }
  return best;
}

function collisionInsight(
  graph: EmpiricalFingerGraph | null,
  policy: AdaptivePolicyConfig,
  muted: (feature: string) => boolean,
): MotorInsightCandidate | null {
  if (graph === null) return null;
  let best: { tax: number; c: MotorInsightCandidate } | null = null;
  for (const d of graph.directionalCollisions) {
    const feature = `${d.fromCode}->${d.toCode}`;
    if (
      d.confidence !== "high" ||
      d.estimatedWpmTax < policy.insightMinDirectionalTax ||
      muted(feature) ||
      (best !== null && d.estimatedWpmTax <= best.tax)
    ) {
      continue;
    }
    const [f, t] = [keyLabel(d.fromCode), keyLabel(d.toCode)];
    best = {
      tax: d.estimatedWpmTax,
      c: {
        kind: "directional_collision",
        feature,
        headline: `${f}→${t} jams, but ${t}→${f} rolls ${Math.round(d.reverseRolloverRatio * 100)}%`,
        detail: `${f}→${t} rolls ${Math.round(d.forwardRolloverRatio * 100)}% with a ${Math.round(d.forwardFlightMs)}ms gap: often pauses on ${f}→${t}, rolls on ${t}→${f}. Worth ~${d.estimatedWpmTax.toFixed(1)} WPM.`,
      },
    };
  }
  for (const c of graph.collisions) {
    const feature = `${c.fromCode}->${c.toCode}`;
    if (
      c.confidence !== "high" ||
      c.estimatedWpmTax < policy.insightMinCollisionTax ||
      muted(feature) ||
      (best !== null && c.estimatedWpmTax <= best.tax)
    ) {
      continue;
    }
    const [f, t] = [keyLabel(c.fromCode), keyLabel(c.toCode)];
    best = {
      tax: c.estimatedWpmTax,
      c: {
        kind: "directional_collision",
        feature,
        headline: `${f}→${t} rarely rolls (${Math.round(c.rolloverRatio * 100)}%)`,
        detail: `${f}→${t} rolls ${Math.round(c.rolloverRatio * 100)}% with a ${Math.round(c.meanFlightMs)}ms gap. Worth ~${c.estimatedWpmTax.toFixed(1)} WPM.`,
      },
    };
  }
  return best?.c ?? null;
}
