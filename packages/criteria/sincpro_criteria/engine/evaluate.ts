import { isDynamic } from "@sincpro/criteria/criteria/dynamic";
import type { Filter } from "@sincpro/criteria/criteria/filter";
import { isTriple, readFilter } from "@sincpro/criteria/criteria/filter";
import type { AnyRecord, Operator, Value } from "@sincpro/criteria/criteria/grammar";
import { InvalidCriteria } from "@sincpro/criteria/criteria/grammar";
import type { Triple } from "@sincpro/criteria/criteria/triple";
import { fold } from "@sincpro/criteria/engine/accents";
import type { Comparing } from "@sincpro/criteria/engine/compare";
import {
  compareValues,
  comparingOf,
  emptyList,
  missing,
  sameValue,
} from "@sincpro/criteria/engine/compare";
import { recordsIn } from "@sincpro/criteria/engine/related";
import type { ResolutionContext } from "@sincpro/criteria/engine/resolve";
import { readsBeforeTheRow, resolve } from "@sincpro/criteria/engine/resolve";
import type { Meta } from "@sincpro/criteria/meta/meta";

/**
 * One comparison, the way the translator would have SQL answer it.
 *
 * @example
 * holds(3, ">", 1); // true
 * holds(null, ">", 1); // false — NULL compares to nothing
 * holds(null, "is null", true); // true
 * holds(null, "=", null); // true — the same question
 * holds([], "=", []); // true — the empty-list question
 * holds("Labs 2024", "starts with", "lab"); // true — a prefix, case-insensitive
 * holds("Impresión", "like", "impresion"); // true — and accent-insensitive, on both sides
 * holds("a_b", "like", "a_b"); // true — `%` and `_` are the text itself, as SQL is told
 * holds("10.00", ">", "9.5", true); // true — a decimal field (`exact`) compares as numbers
 */
export function holds(
  actual: unknown,
  operator: Operator,
  value: Value,
  comparing: Comparing = false,
): boolean {
  if (operator === "is null") return value ? missing(actual) : !missing(actual);

  // Compared with nothing, `=` asks for the records without a value and `!=` for the ones with
  // one: the group of the records without a value is written so.
  if (operator === "=" && missing(value)) return missing(actual);
  if (operator === "!=" && missing(value)) return !missing(actual);

  if (emptyList(value)) {
    const empty = missing(actual) || (Array.isArray(actual) && actual.length === 0);
    if (operator === "=") return empty;
    if (operator === "!=") return !empty;
    // Nobody is left out by none, the records without a value neither.
    if (operator === "not in") return true;
  }

  if (missing(actual)) return false;
  if (operator === "in")
    return asList(value).some((one) => sameValue(actual, one, comparing));
  if (operator === "not in") {
    return !asList(value).some((one) => sameValue(actual, one, comparing));
  }
  // Any other question about nothing has no answer, as in SQL.
  if (missing(value)) return false;

  switch (operator) {
    case "=":
      return sameValue(actual, value, comparing);
    case "!=":
      return !sameValue(actual, value, comparing);
    case ">":
      return compareValues(actual, value, comparing) > 0;
    case ">=":
      return compareValues(actual, value, comparing) >= 0;
    case "<":
      return compareValues(actual, value, comparing) < 0;
    case "<=":
      return compareValues(actual, value, comparing) <= 0;
    case "between": {
      const [from, to] = asList(value);
      if (missing(from) || missing(to)) return false;
      return (
        compareValues(actual, from, comparing) >= 0 &&
        compareValues(actual, to, comparing) <= 0
      );
    }
    case "like":
      return fold(String(actual)).includes(fold(String(value)));
    case "starts with":
      return fold(String(actual)).startsWith(fold(String(value)));
    case "contains":
      return member(actual, value, comparing);
    case "not contains":
      return !member(actual, value, comparing);
    default:
      throw new InvalidCriteria(`no in-memory evaluation for operator '${operator}'`);
  }
}

/**
 * The filter as it is run: its dynamic values and its days read, once. A filter with none is
 * handed back as it is, so the common case costs nothing per row.
 */
function ready<T>(
  filter: Filter<T>,
  meta: Meta | undefined,
  resolution: ResolutionContext | undefined,
): Filter<T> {
  if (!readsBeforeTheRow(filter, meta)) return filter;
  return resolve(readFilter(filter), resolution, meta) as Filter<T>;
}

function answers<T>(record: T, filter: Filter<T>, meta?: Meta): boolean {
  if (isTriple(filter)) {
    const [field, operator, value] = filter as Triple<T>;
    return holdsOver(record as AnyRecord, field, operator, value, meta);
  }
  if ("all" in filter) return filter.all.every((part) => answers(record, part, meta));
  if ("any" in filter) return filter.any.some((part) => answers(record, part, meta));
  if ("negate" in filter) return !answers(record, filter.negate, meta);
  if ("through" in filter) {
    // Some record the relation holds answers the selection — none held, none does.
    const relation = meta?.fields[filter.through];
    return recordsIn((record as AnyRecord)[filter.through], relation).some((one) =>
      answers(one as AnyRecord, filter.selection, relation?.definition ?? undefined),
    );
  }
  return holdsOver(record as AnyRecord, filter.field, filter.operator, filter.value, meta);
}

function holdsOver(
  record: AnyRecord,
  field: string,
  operator: Operator,
  value: Value,
  meta?: Meta,
): boolean {
  let compared = value;
  if (isDynamic(value) && value.$ === "field") {
    compared = record[value.name] as Value;
    // A column against a column that holds nothing is not true and not false, as in SQL.
    if (missing(compared)) return false;
  }
  return holds(record[field], operator, compared, comparingOf(meta, field));
}

/**
 * Whether this record answers the filter. No filter is answered by everything.
 *
 * It takes a filter as it is WRITTEN — triples included — and reads the leaves where it finds
 * them instead of building another tree first: a filter is walked once per row, and a copy
 * per row is a copy too many.
 *
 * A dynamic value (`today`, the user) is read first, with the `resolution` given. Without one it
 * is read at this moment in UTC; pass one to pin the day, to read it on the clock of a `timeZone` —
 * and for `context`, which holds only what the caller puts in it. A `field` value is the row's own:
 * it reads the other column of this record.
 *
 * With the model's `meta`, a field it marks `exact` (a decimal, sent as text so no digit is
 * lost) is compared as a number: `"10.00"` is more than `"9.5"` and equal to `"10.0"`; and a day
 * asked of a date-time is the whole of that day on the clock of the resolution. Without it, values
 * compare as they are — which is what a field nobody described can do.
 *
 * @example
 * matches(dataset, ["row_count", ">", 1000]);
 * matches(dataset, selection.any(["tags", "contains", "raw"], ["producer_id", "is null", true]));
 * matches(invoice, ["amount", ">", "100.00"], meta); // `amount` is exact: compared as a number
 * matches(invoice, ["due", "<", dynamic.today()], meta, { now }); // read on the day `now` says
 * matches(invoice, ["issued_at", ">=", dynamic.today()], meta, { timeZone: "America/La_Paz" });
 */
export function matches<T = AnyRecord>(
  record: T,
  filter: Filter<T> | undefined,
  meta?: Meta,
  resolution?: ResolutionContext,
): boolean {
  if (filter === undefined) return true;
  return answers(record, ready(filter, meta, resolution), meta);
}

/**
 * Every record that answers the filter, in the order they were given. A dynamic value is read
 * once, not once per row.
 */
export function filtered<T = AnyRecord>(
  rows: readonly T[],
  filter: Filter<T> | undefined,
  meta?: Meta,
  resolution?: ResolutionContext,
): T[] {
  if (filter === undefined) return [...rows];
  const run = ready(filter, meta, resolution);
  return rows.filter((row) => answers(row, run, meta));
}

function asList(value: Value): Value[] {
  return Array.isArray(value) ? value : [value];
}

/** `contains` asks about one member: of a list, or of a text. */
function member(actual: unknown, value: Value, comparing: Comparing): boolean {
  if (Array.isArray(actual)) return actual.some((one) => sameValue(one, value, comparing));
  if (typeof actual === "string") return actual.includes(String(value));
  return false;
}
