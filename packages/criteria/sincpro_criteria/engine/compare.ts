import type { Value } from "@sincpro/criteria/criteria/grammar";
import type { Decimal } from "@sincpro/criteria/engine/decimal";
import {
  compareDecimals,
  decimalText,
  readDecimal,
  shortest,
  sideOf,
} from "@sincpro/criteria/engine/decimal";
import { readInstant } from "@sincpro/criteria/engine/temporal";
import type { Meta } from "@sincpro/criteria/meta/meta";

/** Whether the model marks this field `exact`: a decimal, compared as a number. */
export function isExact(meta: Meta | undefined, field: string): boolean {
  return meta?.fields[field]?.exact === true;
}

/** Whether a value is the absence of one. JSON carries `null`; a missing key is `undefined`. */
export function missing(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

/** Whether a value is a list with nothing in it — the question an empty list asks. */
export function emptyList(value: Value): boolean {
  return Array.isArray(value) && value.length === 0;
}

/**
 * Whether two values are the same one, as the engine reads "the same".
 *
 * Lists are compared by their members — `["a"] == ["a"]` is true in the database and false
 * between two arrays in JavaScript — and a date by the instant it names, however it is written.
 * On a field the model marks `exact` (a decimal), two decimals are the same number however many
 * zeros they carry.
 *
 * @example
 * sameValue("2026-01-10T00:00:00Z", "2026-01-09T20:00:00-04:00"); // true
 * sameValue("10.0", "10.00", true); // true
 */
export function sameValue(mine: unknown, theirs: unknown, exact = false): boolean {
  if (mine === theirs) return true;
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    return (
      mine.length === theirs.length &&
      mine.every((one, at) => sameValue(one, theirs[at], exact))
    );
  }
  if (exact) {
    const side = compareDecimals(mine, theirs);
    if (side !== undefined) return side === 0;
  }
  const mineAt = readInstant(mine);
  return mineAt !== undefined && mineAt.getTime() === readInstant(theirs)?.getTime();
}

/**
 * The text two values share when they are the same one ({@link sameValue}): what a group, a cell
 * of a pivot or a count of the different ones is kept by.
 *
 * Its type goes first, or the number `1` and the text `"1"` would be one group.
 *
 * @example
 * keyOf("10.0", true) === keyOf("10.00", true); // true
 * keyOf(1) === keyOf("1"); // false
 */
export function keyOf(value: unknown, exact = false): string {
  if (missing(value)) return "null";
  if (Array.isArray(value)) return JSON.stringify(value.map((one) => keyOf(one, exact)));
  const decimal = exact ? readDecimal(value) : undefined;
  if (decimal !== undefined) return `decimal:${decimalText(shortest(decimal))}`;
  const at = readInstant(value);
  if (at !== undefined) return `instant:${at.getTime()}`;
  if (typeof value === "object") return `object:${JSON.stringify(value)}`;
  return `${typeof value}:${String(value)}`;
}

/** A value with what it is compared by: the digits of an exact number, or the instant of a date. */
interface Comparable {
  value: unknown;
  decimal: Decimal | undefined;
  at: number | undefined;
}

function comparable(value: unknown, exact: boolean): Comparable {
  const decimal = exact ? readDecimal(value) : undefined;
  const at = decimal === undefined ? readInstant(value)?.getTime() : undefined;
  return { value, decimal, at };
}

/** Two values that are there: two exact numbers as numbers, two dates as instants, or as they are. */
function compared(mine: Comparable, theirs: Comparable): number {
  if (mine.decimal !== undefined && theirs.decimal !== undefined)
    return sideOf(mine.decimal, theirs.decimal);
  if (mine.at !== undefined && theirs.at !== undefined) return mine.at - theirs.at;
  const [left, right] = [mine.value as string, theirs.value as string];
  return left < right ? -1 : Number(left > right);
}

/**
 * Where one value falls against another: negative, zero or positive.
 *
 * A missing value comes last here. A filter never reaches this with one — `NULL` compares to
 * nothing, and `matches` answers before asking — and the groups of a level end with the empty one.
 * The rows of a page are ordered by {@link placeValues} instead, which puts `NULL` where the
 * engine's `ORDER BY` puts it. On a field the model marks `exact`, two decimals compare as
 * numbers: `"10.00"` comes after `"9.5"`. Two dates compare as the instants they name.
 */
export function compareValues(mine: unknown, theirs: unknown, exact = false): number {
  if (missing(mine) || missing(theirs))
    return Number(missing(mine)) - Number(missing(theirs));
  return compared(comparable(mine, exact), comparable(theirs, exact));
}

/**
 * Where one value falls against another in the order of a page: `NULL` before every value, so
 * first ascending and last descending — where the engine's `ORDER BY … NULLS FIRST / NULLS
 * LAST` puts it, and where its keyset looks for it. A cursor minted on one side reads on the
 * other only if both place `NULL` alike.
 *
 * @example
 * placeValues(null, "ana"); // -1 — NULL comes first ascending
 * placeValues("ana", "beto"); // -1 — any two values compare as `compareValues` says
 */
export function placeValues(mine: unknown, theirs: unknown, exact = false): number {
  if (missing(mine) || missing(theirs))
    return Number(missing(theirs)) - Number(missing(mine));
  return compareValues(mine, theirs, exact);
}

/** How {@link sortedBy} places the values. */
export interface Placing {
  /** Whether the model marks the field `exact`: a decimal, ordered as a number. */
  exact?: boolean;
  descending?: boolean;

  /** Where an item without a value goes ascending; descending, it is the other end. */
  empty?: "first" | "last";
}

/**
 * The items in the order of a value each one has. The ones that tie stay as they came, so sorting by
 * the last key first and the first key last orders by them all.
 *
 * Each value is read once and not once per comparison: a date or a decimal travels as text, and
 * reading it is most of the work.
 *
 * @example
 * sortedBy(rows, (row) => row.amount, { exact: true, descending: true });
 */
export function sortedBy<Item>(
  items: readonly Item[],
  valueOf: (item: Item) => unknown,
  { exact = false, descending = false, empty = "first" }: Placing = {},
): Item[] {
  const read = items.map((item) => ({ item, by: comparable(valueOf(item), exact) }));
  const emptySide = empty === "first" ? -1 : 1;
  read.sort((mine, theirs) => {
    const isEmpty = missing(mine.by.value);
    const isOtherEmpty = missing(theirs.by.value);
    const side =
      isEmpty || isOtherEmpty
        ? emptySide * (Number(isEmpty) - Number(isOtherEmpty))
        : compared(mine.by, theirs.by);
    return descending ? -side : side;
  });
  return read.map(({ item }) => item);
}
