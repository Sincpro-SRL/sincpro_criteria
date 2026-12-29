import { numberOf } from "@sincpro/criteria/analysis/derive";
import type { AnyRecord, Grain } from "@sincpro/criteria/criteria/grammar";
import { InvalidCriteria } from "@sincpro/criteria/criteria/grammar";
import { missing } from "@sincpro/criteria/engine/compare";
import { periodsOf } from "@sincpro/criteria/engine/grain";
import { readInstant } from "@sincpro/criteria/engine/temporal";
import type { Bucket } from "@sincpro/criteria/page/page";

/** Categories down one axis, and one series of numbers per measure asked for. */
export interface Series {
  categories: string[];
  series: { name: string; values: number[] }[];
}

/** How to read a level of groups as a chart. */
export interface SeriesOptions {
  /** Which measures become series. Without it, every measure the groups carry, plus `count`. */
  measures?: string[];

  /** What a group with no value is called. */
  empty?: string;
}

/**
 * One level of groups as categories and series.
 *
 * @example
 * asSeries(byMonth, { measures: ["total"] });
 * // {categories: ["2026-01", "2026-02"], series: [{name: "total", values: [65000, 30000]}]}
 */
export function asSeries<T = AnyRecord>(
  level: readonly Bucket<T>[],
  options: SeriesOptions = {},
): Series {
  const names = options.measures ?? namesIn(level);
  return {
    categories: level.map((one) => labelOf(one.value, options.empty)),
    series: names.map((name) => ({
      name,
      values: level.map((one) => numberOf(one, name)),
    })),
  };
}

/**
 * The same, for a level whose groups have a level below: the categories are the outer groups
 * and there is one series per inner group — the stacked bar, the grouped bar, the multi-line.
 *
 * A group that answered nothing for an inner category gets a zero, because a chart cannot
 * leave a hole in the middle of a stack.
 *
 * @example
 * asStackedSeries(byJournalThenMonth, { measure: "total" });
 * // {categories: ["SAL", "PUR"], series: [{name: "2026-01", values: [65000, 0]}, …]}
 */
export function asStackedSeries<T = AnyRecord>(
  level: readonly Bucket<T>[],
  options: { measure?: string; empty?: string } = {},
): Series {
  const measure = options.measure ?? "count";
  const inner: string[] = [];
  for (const bucket of level) {
    for (const one of bucket.groups ?? []) {
      const name = labelOf(one.value, options.empty);
      if (!inner.includes(name)) inner.push(name);
    }
  }

  return {
    categories: level.map((one) => labelOf(one.value, options.empty)),
    series: inner.map((name) => ({
      name,
      values: level.map((bucket) => {
        const found = (bucket.groups ?? []).find(
          (one) => labelOf(one.value, options.empty) === name,
        );
        return found === undefined ? 0 : numberOf(found, measure);
      }),
    })),
  };
}

/** The range a series covers, and what a group that is missing from it holds. */
export interface GapOptions {
  grain: Grain;

  /** The first and the last day it covers, both units included. */
  from: Date | string;
  to: Date | string;

  /** What the invented groups measure. Zero for every measure, unless said otherwise. */
  measures?: Record<string, unknown>;
}

function dayOf(written: Date | string): Date {
  const at = readInstant(written);
  if (at === undefined) {
    throw new InvalidCriteria(`a series covers a range of dates; got ${String(written)}`);
  }
  return at;
}

/**
 * The same groups with the empty periods put back.
 *
 * A grouping answers what the rows said; a month with no rows is not a group, it is an
 * absence. A chart that skips it draws a line from January to March as though February had
 * been the same — so the absence has to be made explicit, and only the caller knows the range
 * it was asking about.
 *
 * The invented groups carry `count: 0`, the measures at zero, and `openable: false`: there is
 * nothing in them to open. Every group that answered is kept — the ones outside the range too, and
 * the one with no date, last. A level the server fills (`fill`) needs none of this.
 *
 * @example
 * fillGaps(byMonth, { grain: "month", from: "2026-01-01", to: "2026-04-01" });
 * // January to April: the months that answered, plus the ones that did not, in order
 */
export function fillGaps<T = AnyRecord>(
  level: readonly Bucket<T>[],
  options: GapOptions,
): Bucket<T>[] {
  const dated = level.filter((one) => !missing(one.value));
  const known = new Map(dated.map((one) => [String(one.value), one]));
  // The unit `to` falls in is in the range, so the walk ends right after it.
  const until = new Date(dayOf(options.to).getTime() + 1);
  const every = new Set([
    ...known.keys(),
    ...periodsOf(dayOf(options.from), until, options.grain),
  ]);

  const invented = (value: string): Bucket<T> => ({
    field: level[0]?.field ?? "",
    value,
    count: 0,
    measures: options.measures ?? zeroed(level),
    criteria: {},
    ids: [],
    cursor: null,
    groups: [],
    openable: false,
  });
  // The name of a unit sorts as the unit does: `2026-W09` comes before `2026-W10`.
  const filled = [...every].sort().map((value) => known.get(value) ?? invented(value));
  return [...filled, ...level.filter((one) => missing(one.value))];
}

function zeroed<T>(level: readonly Bucket<T>[]): Record<string, number> {
  const numbers: Record<string, number> = {};
  for (const name of namesIn(level)) numbers[name] = 0;
  return numbers;
}

function namesIn<T>(level: readonly Bucket<T>[]): string[] {
  const names = new Set<string>();
  for (const bucket of level) {
    for (const name of Object.keys(bucket.measures ?? {})) names.add(name);
  }
  return names.size === 0 ? ["count"] : [...names];
}

function labelOf(value: unknown, empty = "—"): string {
  if (value === null || value === undefined) return empty;
  return value instanceof Date ? value.toISOString() : String(value);
}
