import type {
  AnyRecord,
  Criteria,
  Expression,
  Grouping,
  Level,
  Value,
} from "@sincpro/criteria/criteria/grammar";
import { GROUP_COUNT, InvalidCriteria } from "@sincpro/criteria/criteria/grammar";
import { merge, pageAsked } from "@sincpro/criteria/criteria/merge";
import { axisValues } from "@sincpro/criteria/engine/axes";
import { compareValues, missing } from "@sincpro/criteria/engine/compare";
import { mintCursor } from "@sincpro/criteria/engine/cursor";
import { matches } from "@sincpro/criteria/engine/evaluate";
import type { Range } from "@sincpro/criteria/engine/grain";
import { cutTo, partOf, rangeOf } from "@sincpro/criteria/engine/grain";
import { emptyMeasure, measured } from "@sincpro/criteria/engine/measure";
import { orderingFor, sortRows } from "@sincpro/criteria/engine/sort";
import type { Meta } from "@sincpro/criteria/meta/meta";
import type { Bucket } from "@sincpro/criteria/page/page";

/**
 * The key two rows share when they belong to the same bucket.
 *
 * A `Map` keyed by the value itself would give two buckets for two `Date` objects naming the
 * same instant, and one bucket for the number `1` and the text `"1"`.
 */
function keyOf(value: unknown): string {
  if (missing(value)) return "null:";
  if (value instanceof Date) return `datetime:${value.toISOString()}`;
  if (typeof value === "object") return `json:${JSON.stringify(value)}`;
  return `${typeof value}:${String(value)}`;
}

/** One group of a level before it is opened: its value, its rows and what it folded. */
interface Folded<T> {
  value: unknown;
  range: Range | undefined;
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

/** Bucket values as text, with the empty ones last. */
function byValue(mine: unknown, theirs: unknown): number {
  if (missing(mine) && missing(theirs)) return 0;
  if (missing(mine)) return 1;
  if (missing(theirs)) return -1;
  // Numbers are numbers, as in SQL: the group 10 follows 9.
  if (typeof mine === "number" && typeof theirs === "number") return mine - theirs;
  return compareValues(asText(mine), asText(theirs));
}

function asText(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * The groups of one level in the grouping's order — the `ORDER BY` the database applies to a
 * `GROUP BY`, as sincpro_framework's `_ordered_buckets` does.
 *
 * Context: the value sort runs first even when an order is asked, so a tie on `count` or on a
 * measure always falls the same way and a page of groups is the same page every time.
 *
 * 1. By the group's own value — numbers as numbers, text as text, empty last.
 * 2. One stable sort per key of the grouping's order, from the last to the first, so the first
 *    key wins: `count`, a measure, or this level's own field — by the place step 1 gave it.
 *    A key that names another level is that level's to apply, and is skipped here.
 * Final: the groups, ordered.
 */
function ordered<T>(groups: Folded<T>[], grouping: Grouping, level: Level): Folded<T>[] {
  const sorted = [...groups].sort((mine, theirs) => byValue(mine.value, theirs.value));
  const place = new Map(sorted.map((group, position) => [group, position]));
  for (const sort of [...(grouping.order ?? [])].reverse()) {
    const name = sort.field;
    let side: ((mine: Folded<T>, theirs: Folded<T>) => number) | undefined;
    if (name === GROUP_COUNT) {
      side = (mine, theirs) => compareValues(mine.rows.length, theirs.rows.length);
    } else if (grouping.measures !== undefined && name in grouping.measures) {
      side = (mine, theirs) => compareValues(mine.measures[name], theirs.measures[name]);
    } else if (name === level.field) {
      side = (mine, theirs) => place.get(mine)! - place.get(theirs)!;
    }
    if (side === undefined) continue;
    const compare = side;
    sorted.sort((mine, theirs) =>
      sort.descending ? -compare(mine, theirs) : compare(mine, theirs),
    );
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
): Folded<T>[] {
  const held = new Map<string, { value: unknown; range: Range | undefined; rows: T[] }>();
  for (const row of rows) {
    const raw = (row as AnyRecord)[level.field];
    const value = level.part
      ? partOf(raw, level.part)
      : level.grain
        ? cutTo(raw, level.grain)
        : raw;
    const key = keyOf(value);
    const group = held.get(key);
    if (group === undefined) {
      // The range is read off the RAW value, while it is still an instant. The label the
      // bucket carries — "2026-01" — is not one, so a range read back from it would be
      // nothing at all, and the bucket would open on an equality that matches no row.
      held.set(key, {
        value,
        range: level.grain ? rangeOf(raw, level.grain) : undefined,
        rows: [row],
      });
    } else {
      group.rows.push(row);
    }
  }

  if (level.fill) {
    const field = meta.fields[level.field];
    if (field === undefined) throw new InvalidCriteria(`'${level.field}': no such field`);
    for (const value of axisValues(level, field, criteria.selection)) {
      const key = keyOf(value);
      if (!held.has(key)) held.set(key, { value, range: undefined, rows: [] });
    }
  }

  const groups: Folded<T>[] = [];
  for (const group of held.values()) {
    const measures =
      group.rows.length > 0
        ? measured(group.rows, grouping.measures)
        : Object.fromEntries(
            Object.entries(grouping.measures ?? {}).map(([name, one]) => [
              name,
              emptyMeasure(one),
            ]),
          );
    if (grouping.where_measures !== undefined) {
      // `having` reads the numbers the group folded, plus `count` — never the rows' own
      // fields, which is what `where` is for.
      const answered = { [GROUP_COUNT]: group.rows.length, ...measures };
      if (!matches(answered as AnyRecord, grouping.where_measures as Expression)) continue;
    }
    groups.push({ ...group, measures });
  }
  return ordered(groups, grouping as Grouping, level as Level);
}

/**
 * The filter that names one bucket.
 *
 * A grained level is a RANGE and not an equality: the bucket is labelled `"2026-01"` while
 * the rows hold instants, so `registered_at = "2026-01"` would match nothing at all.
 */
function conditionFor<T>(
  level: Level<T>,
  value: unknown,
  range: Range | undefined,
): Expression<T> {
  const field = level.field;
  if (range === undefined) return { field, operator: "=", value: value as Value };
  return {
    all: [
      { field, operator: ">=", value: range.from },
      { field, operator: "<", value: range.to },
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
  const sorts = orderingFor(criteria, meta);
  const inOrder = sortRows(rows, sorts, meta);
  const limit = criteria.pagination?.limit ?? inOrder.length;
  const kept = inOrder.slice(0, limit);
  const last = kept[kept.length - 1];
  return {
    ids: kept.map((row) => (row as AnyRecord)[meta.identity]),
    cursor: inOrder.length > limit && last !== undefined ? mintCursor(last, sorts) : null,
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
): Bucket<T> {
  // The reading that opens this bucket. The grouping is cleared: opening a bucket lists its
  // rows, and a criteria that still asked to group would count them again instead.
  // A part cannot be opened: «every March» is not a condition on the date, so the bucket keeps
  // its parent's criteria and says so instead of pointing at rows that are not its own.
  const opens: Criteria<T> = {
    ...(level.part
      ? criteria
      : merge<T>(criteria, { selection: conditionFor(level, group.value, group.range) })),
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
    groups: tree(group.rows, grouping, opens, rest, meta),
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
): Bucket<T>[] {
  const [level, ...rest] = levels;
  if (level === undefined) return [];
  return folded(rows, grouping, criteria, level, meta).map((group) =>
    opened(group, grouping, criteria, level, rest, meta),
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
 * 1. Refuse what the levels cannot answer (a part with a page of rows, a fill with a filter
 *    or a page over the groups).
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
 */
export function groupsOf<T = AnyRecord>(
  rows: readonly T[],
  criteria: Criteria<T>,
  meta: Meta,
): Grouped<T> {
  const grouping = criteria.grouping;
  const [level, ...rest] = grouping?.group_by ?? [];
  if (grouping === undefined || level === undefined) return { buckets: [], groupsCount: 0 };
  refuseWhatCannotBeAnswered(criteria, grouping);

  const first = folded(rows, grouping, criteria, level, meta);
  return {
    buckets: paged(first, grouping as Grouping).map((group) =>
      opened(group, grouping, criteria, level, rest, meta),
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
): Bucket<T>[] {
  return groupsOf(rows, criteria, meta).buckets;
}
