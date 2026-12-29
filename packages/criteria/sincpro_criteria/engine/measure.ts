import type {
  AnyRecord,
  Grouping,
  Measure,
  MeasureFunction,
} from "@sincpro/criteria/criteria/grammar";
import { GROUP_COUNT } from "@sincpro/criteria/criteria/grammar";
import type { Comparing } from "@sincpro/criteria/engine/compare";
import {
  compareValues,
  comparingOf,
  keyOf,
  missing,
  sortedBy,
} from "@sincpro/criteria/engine/compare";
import type { Decimal } from "@sincpro/criteria/engine/decimal";
import {
  decimalText,
  minus,
  plus,
  readDecimal,
  shared,
  times,
} from "@sincpro/criteria/engine/decimal";
import type { FieldMeta, FieldType, Meta } from "@sincpro/criteria/meta/meta";

/** What a function answers, when it is not a value of the type it folds. */
const MEASURED_AS: Partial<Record<MeasureFunction, FieldType>> = {
  count: "integer",
  count_distinct: "integer",
  avg: "number",
  median: "number",
  percentile: "number",
};

/** The values as exact decimals, when the field is one and every value reads as one. */
function decimalsIn(values: readonly unknown[], exact: boolean): Decimal[] | undefined {
  if (!exact) return undefined;
  const read = values.map(readDecimal);
  return read.every((one) => one !== undefined) ? read : undefined;
}

function sumOf(values: readonly unknown[]): number {
  return values.reduce<number>((total, one) => total + Number(one), 0);
}

/**
 * The value at a fraction of the sorted values, interpolating between the two it falls
 * between — the same `percentile_cont` a database computes, so a reading answered here and
 * answered by Postgres says the same number.
 *
 * @example
 * percentileOf([1, 2, 3, 4], 0.5, false); // 2.5
 * percentileOf(["9.50", "0.20"], 0.5, true); // "4.850"
 */
function percentileOf(values: readonly unknown[], fraction: number, exact: boolean): unknown {
  const ordered = sortedBy(values, (value) => value, { comparing: exact });
  const at = fraction * (ordered.length - 1);
  const below = Math.floor(at);
  if (at === below) return ordered[below];
  const between = [ordered[below], ordered[below + 1]];
  const [low, high, reach] = decimalsIn([...between, at - below], exact) ?? [];
  if (low !== undefined && high !== undefined && reach !== undefined) {
    return decimalText(plus(low, times(minus(high, low), reach)));
  }
  return Number(between[0]) + (Number(between[1]) - Number(between[0])) * (at - below);
}

/**
 * One measure over the values of a group, the empty ones left out.
 *
 * Nothing to fold has no value: a sum of 0 would be one. A decimal field is folded exactly and
 * answered as text, as the server answers it: `"0.1"` and `"0.2"` sum `"0.3"`.
 */
function folded<T>(
  measure: Measure<T>,
  values: readonly unknown[],
  comparing: Comparing,
): unknown {
  const asked = measure.function;
  const exact = comparing === true;
  if (asked === "count") return values.length;
  if (asked === "count_distinct") {
    return new Set(values.map((one) => keyOf(one, comparing))).size;
  }
  if (values.length === 0) return null;
  switch (asked) {
    case "min":
      return values.reduce((least, one) =>
        compareValues(one, least, comparing) < 0 ? one : least,
      );
    case "max":
      return values.reduce((most, one) =>
        compareValues(one, most, comparing) > 0 ? one : most,
      );
    case "bool_and":
      return values.every((one) => one === true);
    case "bool_or":
      return values.some((one) => one === true);
    case "median":
      return percentileOf(values, 0.5, exact);
    case "percentile":
      return percentileOf(values, measure.argument ?? 0.5, exact);
    case "sum":
    case "avg": {
      const total = decimalsIn(values, exact)?.reduce(plus);
      if (total === undefined) {
        return asked === "sum" ? sumOf(values) : sumOf(values) / values.length;
      }
      return decimalText(asked === "sum" ? total : shared(total, values.length));
    }
  }
}

/**
 * Every measure a grouping asks for, over the rows of one bucket. With the model's `meta`, a
 * field it marks `exact` (a decimal) is folded as one, digit by digit.
 *
 * @example
 * measured(rows, { rows: measure.sum("row_count") }); // {rows: 4012933}
 * measured(rows, { total: measure.sum("total") }, meta); // {total: "119.60"}
 * measured([], { rows: measure.sum("row_count") }); // {rows: null} — a count is 0
 */
export function measured<T = AnyRecord>(
  rows: readonly T[],
  measures: Record<string, Measure<T>> | undefined,
  meta?: Meta,
): Record<string, unknown> {
  const numbers: Record<string, unknown> = {};
  for (const [name, one] of Object.entries(measures ?? {}) as [string, Measure<T>][]) {
    const values = rows
      .map((row) => (row as AnyRecord)[one.field])
      .filter((value) => !missing(value));
    numbers[name] = folded(one, values, comparingOf(meta, one.field));
  }
  return numbers;
}

/**
 * What a group of this grouping answers, described as a model describes its fields: how many rows
 * it holds (`count`) and each measure, a number for an average and the type of the field it folds
 * for a sum or a greatest. What `where_measures` is read and compared by, and groups ordered by.
 *
 * @example
 * describeMeasures({ measures: { total: measure.sum("total") } }, meta).fields;
 * // { count: { type: "integer", … }, total: { type: "number", exact: true, … } }
 */
export function describeMeasures<T = AnyRecord>(
  grouping: Grouping<T> | undefined,
  meta: Meta,
): Meta {
  const described = (type: FieldType, folded?: FieldMeta): FieldMeta => ({
    type,
    nullable: true,
    exact: folded?.exact === true && type !== "integer",
    ops: folded?.type === type ? folded.ops : [],
    sortable: true,
    kind: "scalar",
  });
  const fields: Record<string, FieldMeta> = { [GROUP_COUNT]: described("integer") };
  for (const [name, one] of Object.entries(grouping?.measures ?? {}) as [
    string,
    Measure<T>,
  ][]) {
    const field = meta.fields[one.field];
    fields[name] = described(MEASURED_AS[one.function] ?? field?.type ?? "unknown", field);
  }
  return { aggregate: meta.aggregate, identity: "", default_order: "", fields };
}
