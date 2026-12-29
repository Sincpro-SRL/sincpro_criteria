import { missing } from "@sincpro/criteria/engine/compare";
import type { FieldMeta } from "@sincpro/criteria/meta/meta";
import type { Count } from "@sincpro/criteria/page/page";

/** A to-many as it travels: a page of its records, how many there are, and where it goes on. */
interface Collection {
  items: readonly unknown[] | null;
  count?: Count | null;
  cursor?: string | null;
}

/** Whether a relation is held as the page it travels as. The one record of a to-one, when the model
 *  says it is one, may have a field called `items` and is no page. */
export function isCollection(held: unknown, relation?: FieldMeta): held is Collection {
  if (relation?.type === "many2one") return false;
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
export function recordsIn(held: unknown, relation?: FieldMeta): readonly unknown[] {
  if (isCollection(held, relation)) return held.items ?? [];
  if (Array.isArray(held)) return held;
  return missing(held) ? [] : [held];
}

/** Whether every record of a relation is in hand: a page that goes on, or that counts more than it
 *  holds, is some of them only, and one whose records did not come has none. */
export function isWhole(held: unknown): boolean {
  if (!isCollection(held)) return true;
  const { items, count, cursor } = held;
  if (missing(items) || !missing(cursor)) return false;
  return missing(count) || count.value <= items.length;
}
