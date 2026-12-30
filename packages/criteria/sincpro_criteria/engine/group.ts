import type {
  AnyRecord,
  Criteria,
  Expression,
  Fields,
  Grouping,
  Level,
  Measure,
  Value,
} from "@sincpro/criteria/criteria/grammar";
import {
  GROUP_COUNT,
  InvalidCriteria,
  ProgrammingError,
  readFieldPath,
} from "@sincpro/criteria/criteria/grammar";
import { merge, pageAsked } from "@sincpro/criteria/criteria/merge";
import { axisValues } from "@sincpro/criteria/engine/axes";
import { comparingOf, keyOf, missing, sortedBy } from "@sincpro/criteria/engine/compare";
import { mintCursor } from "@sincpro/criteria/engine/cursor";
import { matches } from "@sincpro/criteria/engine/evaluate";
import { rangeNamed, startsOf } from "@sincpro/criteria/engine/grain";
import type { Split } from "@sincpro/criteria/engine/levels";
import { inOrderOf, splitBy } from "@sincpro/criteria/engine/levels";
import { describeMeasures, measured } from "@sincpro/criteria/engine/measure";
import { DEFAULT_LIMIT } from "@sincpro/criteria/engine/paginate";
import { orderingFor, sortRows } from "@sincpro/criteria/engine/sort";
import type { FieldType, Meta } from "@sincpro/criteria/meta/meta";
import { isRelational } from "@sincpro/criteria/meta/meta";
import type { Bucket } from "@sincpro/criteria/page/page";

/** One group of a level before it is opened: its value, its rows and what it folded. */
interface Folded<T> {
  value: unknown;
  rows: T[];
  measures: Record<string, unknown>;
}

/**
 * What a grouping cannot answer, refused naming why: a PART has no filter that opens it, so a
 * page of ids per group would list rows that are not the group's; and a FILLED level lists groups
 * with no rows, which a filter or a page over the groups cannot place.
 */
function refuseWhatCannotBeAnswered<T>(criteria: Criteria<T>, grouping: Grouping<T>): void {
  for (const level of grouping.group_by ?? []) {
    if (level.part != null && pageAsked(criteria.pagination)) {
      throw new InvalidCriteria(
        `'${level.field}' is grouped by a part of the date (${level.part}); a group of a part ` +
          `has no rows to page, because «every ${level.part}» is not a condition on the date`,
      );
    }
    if (
      level.fill &&
      (grouping.where_measures !== undefined || grouping.pagination !== undefined)
    ) {
      throw new InvalidCriteria(
        `'${level.field}' is filled, and a filter or a page over the groups cannot place the ` +
          "groups that have no rows: drop `fill`, or the filter and the page",
      );
    }
  }
}

/**
 * A path, or a field that points at another record, is not grouped here.
 *
 * Memory holds the rows it was given and nothing they point at. Guessing the join would answer
 * a number the database would not. The database adapter is what follows the path.
 */
function refuseRelations<T>(grouping: Grouping<T>, meta: Meta): void {
  for (const level of grouping.group_by ?? []) {
    readFieldPath(level.field);
    const described = meta.fields[level.field];
    const relation =
      level.field.includes(".") ||
      described?.kind === "relation" ||
      (described !== undefined && isRelational(described));
    if (!relation) continue;
    throw new ProgrammingError(
      `a memory repository cannot group by '${level.field}' across a relation; a ` +
        "path to another record is answered by the database adapter",
    );
  }
}

/**
 * What a memory store refuses before it folds, naming the field.
 *
 * Called on the criteria as it was asked: `validate` says of a relation what a database says.
 */
export function refuseAsMemory<T>(grouping: Grouping<T> | undefined, meta: Meta): void {
  if (grouping === undefined) return;
  refuseRelations(grouping, meta);
  refuseMeasures(grouping, meta);
}

/**
 * A fold the field's type does not take, refused when the definition says what it folds.
 *
 * A `Money` publishes no aggregates: summing it would add bolivianos to dollars. A field the
 * definition does not have is refused too. A field that publishes no `aggregates` list is not
 * checked — the server did not say.
 */
function refuseMeasures<T>(grouping: Grouping<T>, meta: Meta): void {
  for (const measure of Object.values(grouping.measures ?? {}) as Measure<T>[]) {
    const described = meta.fields[measure.field];
    if (described === undefined) {
      throw new InvalidCriteria(`'${measure.field}': no such field to fold`);
    }
    const taken = described.aggregates;
    if (taken === undefined || taken.includes(measure.function)) continue;
    throw new InvalidCriteria(
      `'${measure.function}' does not fold '${measure.field}': its type folds ${
        taken.join(", ") || "nothing"
      }`,
    );
  }
}

/**
 * The groups of one level in the grouping's order — the `ORDER BY` the database applies to a
 * `GROUP BY`, as sincpro_framework's `Aggregation.in_order` does.
 *
 * Context: the value sort runs first even when an order is asked, so a tie on `count` or on a
 * measure always falls the same way and a page of groups is the same page every time.
 *
 * 1. By the group's own value — a choice where the model declares it, numbers as numbers, text as
 *    text, empty last.
 * 2. One stable sort per key of the grouping's order, from the last to the first, so the first
 *    key wins: `count` or a measure, no number placed as a row's `NULL` is; or this level's own
 *    field, by the place step 1 gave it. A key that names another level is that level's to apply.
 * 3. Under an order that starts by a number, the groups `fill` added follow the ones with rows:
 *    they have no number to be placed by.
 * Final: the groups, ordered.
 */
function ordered<T>(
  groups: readonly Folded<T>[],
  grouping: Grouping<T>,
  level: Level<T>,
  meta: Meta,
): Folded<T>[] {
  const comparing = comparingOf(meta, level.field);
  const answered = describeMeasures(grouping, meta);
  const choices = meta.fields[level.field]?.choices;
  let sorted = sortedBy(groups, ({ value }) => value, { comparing, empty: "last", choices });
  const place = new Map(sorted.map((group, position) => [group, position]));
  const numberOf = (group: Folded<T>, name: string): unknown =>
    name === GROUP_COUNT ? group.rows.length : group.measures[name];

  const applied = (grouping.order ?? []).filter(
    ({ field }) => field in answered.fields || field === level.field,
  );
  for (const { field, descending } of [...applied].reverse()) {
    sorted = sortedBy(
      sorted,
      (group) => (field in answered.fields ? numberOf(group, field) : place.get(group)),
      { comparing: comparingOf(answered, field), descending },
    );
  }
  if (applied[0] !== undefined && applied[0].field in answered.fields) {
    sorted = sortedBy(sorted, ({ rows }) => Number(rows.length === 0));
  }
  return sorted;
}

/**
 * The groups one level splits the rows into, folded, filtered by `where_measures` and ordered —
 * every one of them: the page, when there is one, is cut by the caller.
 */
function folded<T>(
  rows: readonly T[],
  grouping: Grouping<T>,
  criteria: Criteria<T>,
  level: Level<T>,
  meta: Meta,
  zone: string | undefined,
): Folded<T>[] {
  const groups = splitBy(rows, [level], meta, zone);
  if (level.fill) {
    const described = meta.fields[level.field];
    if (described === undefined)
      throw new InvalidCriteria(`'${level.field}': no such field on ${meta.aggregate}`);
    const comparing = comparingOf(meta, level.field);
    const known = new Set(groups.map(({ path }) => keyOf(path[0], comparing)));
    for (const value of axisValues(level, described, criteria.selection, zone)) {
      if (!known.has(keyOf(value, comparing))) groups.push({ path: [value], rows: [] });
    }
  }

  const answered = describeMeasures(grouping, meta);
  // A filter over the groups reads the numbers each folded, plus `count` — never the rows' own
  // fields, which is what `selection` is for.
  const having = grouping.where_measures as Expression | undefined;
  const kept = groups
    .map(({ path, rows: mine }) => ({
      value: path[0],
      rows: mine,
      measures: measured(mine, grouping.measures, meta),
    }))
    .filter((group) =>
      matches({ [GROUP_COUNT]: group.rows.length, ...group.measures }, having, answered),
    );
  return ordered(kept, grouping, level, meta);
}

/**
 * The filter that names one bucket.
 *
 * A grained level is a RANGE and not an equality: the bucket is labelled `"2026-01"` while
 * the rows hold instants, so `registered_at = "2026-01"` would match nothing at all. A date kept
 * as text takes no `>=`: its rows are the ones that start with the days of the unit.
 */
function conditionFor<T>(
  level: Level<T>,
  value: unknown,
  type: FieldType | undefined,
  zone: string | undefined,
): Expression<T> {
  // A path is refused before a condition is built. What remains names a field of the record.
  const field = level.field as Fields<T>;
  const label = String(value);
  // A field of days is asked for days, the same ones on every clock.
  const clock = type === "date" ? undefined : zone;
  const range =
    level.grain == null || missing(value) ? undefined : rangeNamed(label, level.grain, clock);
  // The rows with no value are asked with `= null`.
  if (level.grain == null || range === undefined) {
    return { field, operator: "=", value: (value ?? null) as Value };
  }
  if (type === "text") {
    return {
      any: startsOf(label, level.grain).map((one) => ({
        field,
        operator: "starts with",
        value: one,
      })),
    };
  }
  const isDay = type === "date";
  return {
    all: [
      { field, operator: ">=", value: isDay ? range.from.slice(0, 10) : range.from },
      { field, operator: "<", value: isDay ? range.to.slice(0, 10) : range.to },
    ],
  };
}

/**
 * The identities of a bucket's first page, and where the next one starts inside it.
 *
 * Only when the criteria asked for a page. Ids and not records, the way the engine answers:
 * light enough for thousands of buckets, and enough to select, compare and open later.
 */
function pageOfIds<T>(
  rows: readonly T[],
  criteria: Criteria<T>,
  meta: Meta,
): { ids: unknown[]; cursor: string | null } {
  if (!pageAsked(criteria.pagination)) return { ids: [], cursor: null };
  const { limit = DEFAULT_LIMIT, strategy } = criteria.pagination ?? {};
  const sorts = orderingFor(criteria, meta);
  const kept = sortRows(rows, sorts, meta).slice(0, limit);
  const last = kept[kept.length - 1];
  // Rows skipped by counting go on by counting: there is no cursor to hand over.
  const isOver = rows.length <= limit || (strategy !== undefined && "rows" in strategy);
  return {
    ids: kept.map((row) => (row as AnyRecord)[meta.identity]),
    cursor: isOver || last === undefined ? null : mintCursor(last, sorts, meta),
  };
}

/**
 * One group as the bucket a client reads, with the levels below it.
 *
 * Context: a group above another shows the groups below it, not rows — only the deepest level
 * reads the ids of its first page and the cursor to go on, as the database does.
 */
function opened<T>(
  group: Folded<T>,
  grouping: Grouping<T>,
  criteria: Criteria<T>,
  level: Level<T>,
  rest: readonly Level<T>[],
  meta: Meta,
  zone: string | undefined,
): Bucket<T> {
  // The reading that opens this bucket. The grouping is cleared: opening a bucket lists its
  // rows, and a criteria that still asked to group would count them again instead.
  // A part cannot be opened: «every March» is not a condition on the date, so the bucket keeps
  // its parent's criteria and says so instead of pointing at rows that are not its own.
  const type = meta.fields[level.field]?.type;
  const opens: Criteria<T> = {
    ...(level.part
      ? criteria
      : merge<T>(criteria, { selection: conditionFor(level, group.value, type, zone) })),
    grouping: {},
  };
  const { ids, cursor } =
    rest.length === 0 ? pageOfIds(group.rows, criteria, meta) : { ids: [], cursor: null };

  return {
    field: level.field,
    value: group.value,
    count: group.rows.length,
    measures: group.measures,
    criteria: opens,
    ids,
    cursor,
    groups: tree(group.rows, grouping, opens, rest, meta, zone),
    ...(level.part ? { openable: false } : {}),
  };
}

/** Every group of the levels given, whole: the page of a grouping cuts its first level only. */
function tree<T>(
  rows: readonly T[],
  grouping: Grouping<T>,
  criteria: Criteria<T>,
  levels: readonly Level<T>[],
  meta: Meta,
  zone: string | undefined,
): Bucket<T>[] {
  const [level, ...rest] = levels;
  if (level === undefined) return [];
  return folded(rows, grouping, criteria, level, meta, zone).map((group) =>
    opened(group, grouping, criteria, level, rest, meta, zone),
  );
}

/** The groups of the first level a grouping's page keeps. Without a page, every one of them. */
function paged<G>(groups: G[], grouping: Grouping): G[] {
  const pagination = grouping.pagination;
  if (pagination === undefined) return groups;
  const strategy = pagination.strategy;
  const from = strategy !== undefined && "rows" in strategy ? strategy.rows : 0;
  const limit = pagination.limit ?? groups.length;
  return groups.slice(from, from + limit);
}

/** A grouping answered: the buckets of its first level's page, and how many groups it makes. */
export interface Grouped<T = AnyRecord> {
  buckets: Bucket<T>[];

  /**
   * How many groups the first level makes after `where_measures`, whatever page `buckets`
   * holds — what a screen shows as «1–80 of 800 groups». In memory every group is in hand,
   * so it is always the exact number.
   */
  groupsCount: number;
}

/**
 * The groups a criteria's grouping asks for, over rows already filtered, as
 * sincpro_framework's memory repository answers them.
 *
 * Context: the page cuts the FIRST level only; the levels below come whole for the groups on
 * the page, and only the deepest level carries the ids and cursor of its rows.
 *
 * 1. Refuse what the levels cannot answer: a part with a page of rows, a fill with a filter
 *    or a page over the groups, a path or a relation (memory holds no other record), and a
 *    fold the field's type does not take.
 * 2. Fold, filter and order every group of the first level, and count them.
 * 3. Final: cut the page and open each group on it, level by level.
 *
 * @example
 * // simple: one level, every group
 * groupsOf(rows, criteria().groupBy("encoding").value, meta);
 *
 * @example
 * // medium: the second page of 10 groups, by count, with how many there are in all
 * groupsOf(rows, criteria().groupBy("encoding").orderGroups("-count").limitGroups(10).offsetGroups(10).value, meta);
 *
 * @example
 * // complex: two levels and a page of rows — ids only on the producers, the deepest level
 * groupsOf(rows, criteria().groupBy("encoding", "producer_id").limitGroups(5).limit(20).value, meta);
 *
 * @example
 * // a date-time cut on the caller's clock; UTC when no zone is passed
 * groupsOf(rows, criteria().groupBy(["placed_at", "month"]).value, meta, "America/La_Paz");
 */
export function groupsOf<T = AnyRecord>(
  rows: readonly T[],
  criteria: Criteria<T>,
  meta: Meta,
  zone?: string,
): Grouped<T> {
  const grouping = criteria.grouping;
  const [level, ...rest] = grouping?.group_by ?? [];
  if (grouping === undefined || level === undefined) return { buckets: [], groupsCount: 0 };
  refuseWhatCannotBeAnswered(criteria, grouping);
  refuseAsMemory(grouping, meta);

  const first = folded(rows, grouping, criteria, level, meta, zone);
  return {
    buckets: paged(first, grouping as Grouping).map((group) =>
      opened(group, grouping, criteria, level, rest, meta, zone),
    ),
    groupsCount: first.length,
  };
}

/**
 * The buckets a criteria's grouping asks for, over rows already filtered — {@link groupsOf}
 * without the count of groups.
 *
 * @example
 * bucketsOf(rows, criteria().groupBy("encoding").measures({ rows: measure.sum("row_count") }).value, meta);
 */
export function bucketsOf<T = AnyRecord>(
  rows: readonly T[],
  criteria: Criteria<T>,
  meta: Meta,
  zone?: string,
): Bucket<T>[] {
  return groupsOf(rows, criteria, meta, zone).buckets;
}

/** The groups of the deepest level inside this one that are answered, itself when it is there: a
 *  filter over the groups leaves some out at every level. */
function deepestIn<T>(
  group: Folded<T>,
  above: readonly unknown[],
  grouping: Grouping<T>,
  criteria: Criteria<T>,
  levels: readonly Level<T>[],
  meta: Meta,
  zone: string | undefined,
): Split<T>[] {
  const path = [...above, group.value];
  const [level, ...rest] = levels;
  if (level === undefined) return [{ path, rows: group.rows }];
  return folded(group.rows, grouping, criteria, level, meta, zone).flatMap((below) =>
    deepestIn(below, path, grouping, criteria, rest, meta, zone),
  );
}

/**
 * The first rows of every group of the deepest level, as many of each as the page asks for: the
 * records that come beside the groups when a criteria asks for both.
 *
 * Context: a page of every row would leave the last groups with none. The groups come by their
 * values, the empty one first, and the rows of each in the criteria's order. The rows of a group
 * that is not answered — a page or a filter over the groups leaves it out — stay out too.
 *
 * @example
 * // the two largest datasets of each encoding
 * firstOfEachGroup(rows, criteria().groupBy("encoding").order("-size").limit(2).value, meta);
 */
export function firstOfEachGroup<T = AnyRecord>(
  rows: readonly T[],
  criteria: Criteria<T>,
  meta: Meta,
  zone?: string,
): T[] {
  const { limit = DEFAULT_LIMIT } = criteria.pagination ?? {};
  const grouping = criteria.grouping;
  const [level, ...rest] = grouping?.group_by ?? [];
  if (grouping === undefined || level === undefined) return [];
  refuseWhatCannotBeAnswered(criteria, grouping);
  refuseAsMemory(grouping, meta);

  const inOrder = sortRows(rows, orderingFor(criteria, meta), meta);
  const first = folded(inOrder, grouping, criteria, level, meta, zone);
  const answered = paged(first, grouping as Grouping).flatMap((group) =>
    deepestIn(group, [], grouping, criteria, rest, meta, zone),
  );
  return inOrderOf(answered, [level, ...rest], meta, "rows").flatMap((group) =>
    group.rows.slice(0, limit),
  );
}
