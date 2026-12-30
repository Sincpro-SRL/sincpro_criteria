import type { CriteriaFor } from "@sincpro/criteria/criteria/builder";
import { plain, readLevel } from "@sincpro/criteria/criteria/builder";
import type {
  AnyRecord,
  Criteria,
  Expression,
  Specification,
} from "@sincpro/criteria/criteria/grammar";
import { InvalidCriteria } from "@sincpro/criteria/criteria/grammar";
import { pageAsked } from "@sincpro/criteria/criteria/merge";
import { filtered } from "@sincpro/criteria/engine/evaluate";
import { firstOfEachGroup, groupsOf, refuseAsMemory } from "@sincpro/criteria/engine/group";
import { describeMeasures } from "@sincpro/criteria/engine/measure";
import type { Paged } from "@sincpro/criteria/engine/paginate";
import { paginate } from "@sincpro/criteria/engine/paginate";
import type { Axes } from "@sincpro/criteria/engine/pivot";
import { pivotOf } from "@sincpro/criteria/engine/pivot";
import { isCollection, isWhole, recordsIn } from "@sincpro/criteria/engine/related";
import type { ResolutionContext } from "@sincpro/criteria/engine/resolve";
import { withValuesRead, withWholeDays } from "@sincpro/criteria/engine/resolve";
import { orderingFor, sortRows } from "@sincpro/criteria/engine/sort";
import type { FieldMeta, Meta } from "@sincpro/criteria/meta/meta";
import { isRelational } from "@sincpro/criteria/meta/meta";
import type { Bucket, Dropped, Page, Pivot } from "@sincpro/criteria/page/page";
import { validate } from "@sincpro/criteria/validate";

/** The clock of whoever asks: a zone, or everything a dynamic value reads. UTC without one. */
export type Clock = string | ResolutionContext;

/** How many records of a relation come with each record when its node asks for no page. */
const NESTED_LIMIT = 40;

/** A criteria as it is run: what the model could not answer, and the clock it is read on. */
interface Asked<T> {
  criteria: Criteria<T>;
  dropped: Dropped[];
  resolution: ResolutionContext;
}

/**
 * The criteria read as a server reads it, on the clock of the caller. «Now» is one instant for the
 * whole answer, the relations it brings included.
 *
 * 1. Its dynamic values are read.
 * 2. Each condition, as it was asked, by the operators and the type of its field.
 * Final: a day asked of a date-time is written as its two instants. Before step 2, a field that
 * takes no `>=` would refuse the half of a question nobody asked it.
 *
 * @throws {InvalidCriteria} when it asks for something the model refuses.
 */
function read<T>(written: Criteria<T>, meta: Meta, clock: Clock | undefined): Asked<T> {
  const asker = typeof clock === "string" ? { timeZone: clock } : clock;
  const resolution: ResolutionContext = { now: new Date(), ...asker };
  const measured = describeMeasures(written.grouping, meta);
  const selection = withValuesRead(written.selection, resolution, meta);
  const totals = withValuesRead(
    written.grouping?.where_measures as Expression | undefined,
    resolution,
    measured,
  );
  const { criteria, dropped, refused } = validate<T>(
    {
      ...written,
      ...(selection && { selection }),
      ...(totals && { grouping: { ...written.grouping, where_measures: totals } }),
    } as Criteria<T>,
    meta,
  );
  if (refused[0] !== undefined) throw new InvalidCriteria(refused[0].message);
  const { where_measures: asked } = criteria.grouping ?? {};
  const having = withWholeDays(asked as Expression | undefined, resolution, measured);
  const filter = withWholeDays(criteria.selection, resolution, meta);
  return {
    criteria: {
      ...criteria,
      ...(filter && { selection: filter }),
      ...(having && { grouping: { ...criteria.grouping, where_measures: having } }),
    } as Criteria<T>,
    dropped,
    resolution,
  };
}

/** Whether a criteria asks for the first rows of every group, and not for a page of them all. */
function asksRowsOfGroups<T>({ grouping, pagination }: Criteria<T>): boolean {
  const isGrouped = (grouping?.group_by ?? []).length > 0;
  return isGrouped && pageAsked(pagination) && pagination?.limit !== 0;
}

/**
 * The names a specification brings besides the identity: what it names, or the display when it
 * names none — an empty specification is a reference (sincpro_framework's `Meta.masked`).
 */
function brought(specification: Specification, meta: Meta): string[] {
  const named = Object.keys(specification);
  return named.length === 0 && meta.display ? [meta.display] : named;
}

/**
 * A relation as a server brings it: the records it holds, answered by the node that names it — a
 * criteria of its own, with its filter, its order, its page and what to bring of each.
 *
 *     lines: { order: [{ field: "quantity", descending: true }], pagination: { limit: 1 } }
 *         ->  { items: [the largest line], count: { value: 2, exact: true }, cursor: "eyJ…" }
 *
 * Context: a page that goes on holds the first of the records, and they say nothing of the rest:
 * each is cut to what the node brings, and the page keeps its count and its cursor.
 *
 * 1. A to-one: its record, or `null` when the node's filter leaves it out.
 * 2. A page: its first records as the node asks them, 40 when it does not say how many.
 * Final: a list written as a list stays one, whole unless the node says how many.
 */
function related(
  held: unknown,
  node: Criteria,
  relation: FieldMeta,
  definition: Meta,
  clock: Clock | undefined,
): unknown {
  const isPage = isCollection(held, relation);
  if (isPage && !isWhole(held)) {
    const cut = (one: unknown): unknown => masked(one, node.specification, definition, clock);
    return { ...held, items: held.items?.map(cut) ?? null };
  }
  const records = recordsIn(held, relation) as readonly AnyRecord[];
  const limit = node.pagination?.limit ?? (isPage ? NESTED_LIMIT : records.length);
  const asked = { ...node, grouping: {}, pagination: { limit } };
  const { rows, count, cursor } = answer(records, asked, definition, clock);
  if (isPage) return { items: rows, count, cursor };
  return Array.isArray(held) ? rows : (rows[0] ?? null);
}

/**
 * One record as the wire hands it back under a specification (sincpro_framework's `cut_record`).
 *
 *     masked(row, undefined, meta)        → the record whole: nothing was asked
 *     masked(row, {}, meta)               → { dataset_id, name }   a reference: identity, display
 *     masked(row, { encoding: {} }, meta) → { dataset_id, encoding }
 *
 * The identity always travels: a record whose id did not cannot be opened, refreshed or cached.
 * A field named but absent travels as `null`, as the server writes it.
 *
 * Context: a screen that reads a reference (`matching`) and then a field the reference does not
 * carry draws nothing against a real backend; here it draws nothing too.
 *
 * 1. Nothing asked, or not a record: as it is.
 * 2. The identity, then each name the specification brings (`brought`).
 *    2.1 A relation is read by its own node ({@link related}).
 *    2.2 An embedded value is cut by the field's `definition`, in turn — each item of a list.
 *    2.3 A relation whose `definition` is not here goes as it came: the engine has no model of the
 *        other side, the same reason `validate` keeps its node unchecked.
 * Final: a new record holding only those fields, in that order.
 */
export function masked<T>(
  record: T,
  specification: Specification<T> | undefined,
  meta: Meta,
  clock?: Clock,
): T {
  if (specification === undefined || record === null || typeof record !== "object")
    return record;
  const source = record as AnyRecord;
  const nodes = specification as Readonly<Record<string, Criteria | undefined>>;
  const out: AnyRecord = meta.identity
    ? { [meta.identity]: source[meta.identity] ?? null }
    : {};
  for (const name of brought(specification as Specification, meta)) {
    const value = source[name] ?? null;
    const node = nodes[name] ?? {};
    const field = meta.fields[name];
    const definition = field?.definition ?? undefined;
    const cut = (one: unknown): unknown =>
      definition === undefined ? one : masked(one, node.specification, definition, clock);
    if (field !== undefined && definition !== undefined && isRelational(field)) {
      out[name] = related(value, node, field, definition, clock);
    } else {
      out[name] = Array.isArray(value) ? value.map(cut) : cut(value);
    }
  }
  return out as T;
}

/**
 * The page a criteria asks for, out of the rows given.
 *
 * What the model cannot answer is dropped and reported, exactly as a server would; what it
 * would refuse is thrown, also as a server would, because a page ordered by a column that
 * cannot be paged is not a page with a warning — it is a page missing rows. Each record comes
 * back as the specification masks it ({@link masked}): `matching`'s reference is its identity
 * and its display, never the record whole, and a relation it names is a criteria of its own.
 *
 * A criteria that groups and asks a page of rows is answered the first rows of every group, as many
 * of each as the page says: `count` is then how many came, and there is no cursor, because each
 * group goes on by its own.
 *
 * @throws {InvalidCriteria} when the criteria asks for something the model refuses.
 *
 * @example
 * answer(rows, criteria().selection(["encoding", "=", "utf-8"]).limit(20), meta);
 *
 * @example
 * // since the midnight of today in La Paz
 * answer(rows, criteria().selection(["placed_at", ">=", dynamic.today()]), meta, "America/La_Paz");
 */
export function answer<T = AnyRecord>(
  rows: readonly T[],
  written: CriteriaFor<T>,
  meta: Meta,
  clock?: Clock,
): Page<T> {
  const { criteria, dropped, resolution } = read(plain(written), meta, clock);
  const matching = filtered(rows, criteria.selection, meta, resolution);
  const sorts = orderingFor(criteria, meta);
  const ofGroups = asksRowsOfGroups(criteria);
  const page: Paged<T> = ofGroups
    ? { rows: firstOfEachGroup(matching, criteria, meta, resolution.timeZone), cursor: null }
    : paginate(sortRows(matching, sorts, meta), criteria, sorts, meta);

  return {
    // Masked after paging: the cursor was minted from the whole row, as the server mints it.
    rows: page.rows.map((row) => masked(row, criteria.specification, meta, resolution)),
    cursor: page.cursor,
    // In memory there is nothing to cap: the rows are all here, so the count is exact
    // whatever the criteria was willing to settle for.
    count:
      criteria.count === "none"
        ? null
        : { value: ofGroups ? page.rows.length : matching.length, exact: true },
    meta,
    dropped,
  };
}

/** The groups of the rows that match, and what the envelope around them says. */
function groupsAnswered<T>(
  matching: readonly T[],
  { criteria, dropped, resolution }: Asked<T>,
  meta: Meta,
): Page<Bucket<T>> {
  const zone = resolution.timeZone;
  const { buckets, groupsCount } = groupsOf(matching, criteria, meta, zone);
  const answered = asksRowsOfGroups(criteria)
    ? firstOfEachGroup(matching, criteria, meta, zone)
    : matching;
  return {
    rows: buckets,
    cursor: null,
    count: criteria.count === "none" ? null : { value: answered.length, exact: true },
    meta,
    dropped,
    groupsCount,
  };
}

/** A criteria that groups, read. A relation is the database's to follow: said by name before the
 *  model is asked about it. */
function readGrouping<T>(
  written: CriteriaFor<T>,
  meta: Meta,
  clock: Clock | undefined,
): Asked<T> {
  const asked = plain(written);
  refuseAsMemory(asked.grouping, meta);
  return read(asked, meta, clock);
}

/**
 * The buckets a criteria's grouping asks for, out of the rows given.
 *
 * A grouped answer is a page of buckets — the engine gives them a field name of their own and
 * the same envelope around them — so this is the same shape as {@link answer}, with `rows`
 * holding the buckets of the first level's page and `groupsCount` how many groups it makes in
 * all. Every group is in hand here, so that count is always exact. `count` is the one the page
 * of records beside the groups carries.
 *
 * @throws {InvalidCriteria} when the criteria asks for something the model refuses.
 *
 * @example
 * // a date-time cut into months on the caller's clock
 * answerGroups(rows, criteria().groupBy(["placed_at", "month"]), meta, "America/La_Paz");
 */
export function answerGroups<T = AnyRecord>(
  rows: readonly T[],
  written: CriteriaFor<T>,
  meta: Meta,
  clock?: Clock,
): Page<Bucket<T>> {
  const asked = readGrouping(written, meta, clock);
  const { criteria, resolution } = asked;
  return groupsAnswered(filtered(rows, criteria.selection, meta, resolution), asked, meta);
}

/**
 * {@link answerGroups} over rows the criteria matched already, as a source that does not group
 * handed them over. They are not judged again: that source read «today» on a clock of its own, and
 * on this one some of them could be left out.
 *
 * @example
 * foldGroups(everyRowOf(page), criteria().selection(["due", "<", dynamic.today()]).groupBy("state"), meta);
 */
export function foldGroups<T = AnyRecord>(
  matching: readonly T[],
  written: CriteriaFor<T>,
  meta: Meta,
  clock?: Clock,
): Page<Bucket<T>> {
  return groupsAnswered(matching, readGrouping(written, meta, clock), meta);
}

/**
 * The pivot of two axes over the rows a criteria matches: read, filtered and refused as
 * {@link answerGroups} does it, with each axis a level of the grouping.
 *
 * @throws {InvalidCriteria} when an axis is a field the model cannot split by.
 *
 * @example
 * answerPivot(rows, criteria(), { rows: ["encoding"], columns: [["placed_at", "month"]] }, meta);
 */
export function answerPivot<T = AnyRecord>(
  rows: readonly T[],
  written: CriteriaFor<T>,
  axes: Axes<T>,
  meta: Meta,
  clock?: Clock,
): Pivot {
  const grouping = {
    group_by: [...axes.rows, ...axes.columns].map((one) => readLevel<T>(one)),
    ...(axes.measures && { measures: axes.measures }),
  };
  const { criteria, resolution } = readGrouping({ ...plain(written), grouping }, meta, clock);
  const matching = filtered(rows, criteria.selection, meta, resolution);
  return pivotOf(matching, axes, resolution.timeZone, meta);
}
