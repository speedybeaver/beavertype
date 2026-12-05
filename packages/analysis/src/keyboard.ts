import type { WindowedStats } from "./types";

/** Physical ANSI key: row (1 = number row … 4 = bottom letter row, 5 = space), left edge `col` and `width` in key-widths. */
export type KeyGeometry = {
  row: number;
  col: number;
  width: number;
  defaultLabel: string;
};

function rowOf(
  row: number,
  startCol: number,
  keys: readonly (readonly [string, string])[],
): [string, KeyGeometry][] {
  return keys.map(([code, defaultLabel], i) => [
    code,
    { row, col: startCol + i, width: 1, defaultLabel },
  ]);
}

const letters = (s: string): [string, string][] =>
  Array.from(s, (c) => [`Key${c.toUpperCase()}`, c]);

/** Shared ANSI physical geometry for the finger graph and the SVG keyboard. */
export const ANSI_KEY_GEOMETRY: Readonly<Record<string, KeyGeometry>> =
  Object.freeze(
    Object.fromEntries([
      ...rowOf(1, 0, [
        ["Backquote", "`"],
        ...Array.from(
          "1234567890",
          (d) => [`Digit${d}`, d] as [string, string],
        ),
        ["Minus", "-"],
        ["Equal", "="],
      ]),
      ...rowOf(2, 1.5, [
        ...letters("qwertyuiop"),
        ["BracketLeft", "["],
        ["BracketRight", "]"],
      ]),
      ["Backslash", { row: 2, col: 13.5, width: 1.5, defaultLabel: "\\" }],
      ...rowOf(3, 1.75, [
        ...letters("asdfghjkl"),
        ["Semicolon", ";"],
        ["Quote", "'"],
      ]),
      ...rowOf(4, 2.25, [
        ...letters("zxcvbnm"),
        ["Comma", ","],
        ["Period", "."],
        ["Slash", "/"],
      ]),
      ["Space", { row: 5, col: 3.75, width: 6.25, defaultLabel: "␣" }],
    ]) as Record<string, KeyGeometry>,
  );

/** Euclidean distance between key centres in key-widths, or null for unmapped codes. */
export function physicalKeyDistance(
  codeA: string,
  codeB: string,
): number | null {
  const a = ANSI_KEY_GEOMETRY[codeA];
  const b = ANSI_KEY_GEOMETRY[codeB];
  if (a === undefined || b === undefined) return null;
  return Math.hypot(a.col + a.width / 2 - (b.col + b.width / 2), a.row - b.row);
}

/**
 * Keycap legend per code: the dominant observed produced key (handles
 * non-QWERTY / emulated layouts), falling back to the ANSI default label.
 */
export function resolveKeyLabels(
  stats: WindowedStats | { codeToKey: Record<string, Record<string, number>> },
): Record<string, string> {
  const counts: Record<string, Record<string, number>> = {};
  const add = (
    src: Record<string, Record<string, number>> | undefined,
  ): void => {
    for (const [code, keys] of Object.entries(src ?? {})) {
      const acc = (counts[code] ??= {});
      for (const [k, n] of Object.entries(keys)) acc[k] = (acc[k] ?? 0) + n;
    }
  };
  if ("weeks" in stats) {
    for (const week of Object.values(stats.weeks)) add(week.codeToKey);
  } else {
    add(stats.codeToKey);
  }

  const out: Record<string, string> = {};
  for (const [code, geo] of Object.entries(ANSI_KEY_GEOMETRY)) {
    out[code] = geo.defaultLabel;
  }
  for (const [code, keys] of Object.entries(counts)) {
    let best: string | null = null;
    let bestN = 0;
    for (const [k, n] of Object.entries(keys)) {
      if (n > bestN || (n === bestN && best !== null && k < best)) {
        best = k;
        bestN = n;
      }
    }
    if (best !== null) out[code] = best;
  }
  return out;
}
