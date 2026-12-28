import { missing } from "@sincpro/criteria/engine/compare";

/** A to-many as it travels: a page of its records, how many there are, and where it goes on. */
interface Collection {
  items: readonly unknown[] | null;
  cursor?: string | null;
}

/** Whether a relation is held as the page it travels as. */
export function isCollection(held: unknown): held is Collection {
  return typeof held === "object" && held !== null && !Array.isArray(held) && "items" in held;
}

/**
 * The records a relation holds, however it is written: a list, the page a to-many travels as, or
 * the one record of a to-one. Nothing held is no record.
 *
 * @example
 * recordsIn({ items: [line], count: { value: 1, exact: true }, cursor: null }); // [line]
 * recordsIn(customer); // [customer]
 * recordsIn(null); // []
 */
export function recordsIn(held: unknown): readonly unknown[] {
  if (isCollection(held)) return held.items ?? [];
  if (Array.isArray(held)) return held;
  return missing(held) ? [] : [held];
}

/** Whether every record of a relation is in hand: a page that goes on is the first of them only, and
 *  one whose records did not come has none. */
export function isWhole(held: unknown): boolean {
  return !isCollection(held) || (!missing(held.items) && missing(held.cursor));
}
