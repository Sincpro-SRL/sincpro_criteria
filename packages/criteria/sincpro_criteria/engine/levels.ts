import type { AnyRecord, Grain, Level } from "@sincpro/criteria/criteria/grammar";
import { InvalidCriteria } from "@sincpro/criteria/criteria/grammar";
import { comparingOf, keyOf, sortedBy } from "@sincpro/criteria/engine/compare";
import { cutTo, partOf } from "@sincpro/criteria/engine/grain";
import { isInstant } from "@sincpro/criteria/engine/temporal";
import type { Meta } from "@sincpro/criteria/meta/meta";

/** The rows that fall in one group: its value at each level, from the first to the deepest. */
export interface Split<T> {
  path: unknown[];
  rows: T[];
}

/** How long a text writes a date to its minute, before the zone it may say: `2026-03-01T02:00`. */
const TO_THE_MINUTE = 16;

/**
 * The group a row falls in at a level: the value of its field, or the date in it cut to the unit of
 * time or the part the level asks for. A row with no value is in the empty group, `null`.
 *
 * Only a date-time moves onto `zone`: a day is the same one everywhere, and a text names no instant —
 * it is cut by the date it writes, whatever zone it says.
 *
 * @throws {InvalidCriteria} when a text to cut writes no date.
 */
function groupOf<T>(
  row: T,
  level: Level<T>,
  meta: Meta | undefined,
  zone: string | undefined,
): unknown {
  const raw = (row as AnyRecord)[level.field];
  if (level.grain == null && level.part == null) return raw ?? null;
  const type = meta?.fields[level.field]?.type;
  const isText = type === "text" && typeof raw === "string";
  const written = isText ? raw.slice(0, TO_THE_MINUTE) : raw;
  if (isText && !isInstant(raw)) {
    throw new InvalidCriteria(`'${raw}' is not a date: it cannot be cut to a unit of time`);
  }
  const clock = type === "date" || isText ? undefined : zone;
  if (level.part != null) return partOf(written, level.part, clock);
  return cutTo(written, level.grain as Grain, clock) ?? null;
}

/**
 * The rows split by every level at once, as a `GROUP BY` over them all: each group once, in the
 * order its first row came, and its rows in the order they came. Two ways of writing one value,
 * `"10.0"` and `"10.00"`, are the first that came, in every group.
 *
 *     splitBy(rows, [{ field: "encoding" }, { field: "registered_at", grain: "month" }], …)
 *         ->  [{ path: ["utf-8", "2026-01"], rows: […] }, { path: ["latin-1", "2026-02"], rows: […] }]
 */
export function splitBy<T>(
  rows: readonly T[],
  levels: readonly Level<T>[],
  meta: Meta | undefined,
  zone: string | undefined,
): Split<T>[] {
  const comparing = levels.map((level) => comparingOf(meta, level.field));
  const first = levels.map(() => new Map<string, unknown>());
  const held = new Map<string, Split<T>>();
  for (const row of rows) {
    const values = levels.map((level) => groupOf(row, level, meta, zone));
    const keys = values.map((value, at) => keyOf(value, comparing[at]));
    const group = held.get(JSON.stringify(keys));
    if (group !== undefined) {
      group.rows.push(row);
      continue;
    }
    for (const [at, key] of keys.entries()) {
      if (!first[at]!.has(key)) first[at]!.set(key, values[at]);
    }
    held.set(JSON.stringify(keys), {
      path: keys.map((key, at) => first[at]!.get(key)),
      rows: [row],
    });
  }
  return [...held.values()];
}

/**
 * The groups in the order of their values, level by level.
 *
 * As `"groups"` — the axes of a pivot — they come as the groups of a level do: a choice where the
 * model declares it, and the empty one last. As `"rows"`, what is listed beside the groups, they
 * come by the value itself, the empty one first.
 */
export function inOrderOf<T>(
  groups: readonly Split<T>[],
  levels: readonly Level<T>[],
  meta: Meta | undefined,
  as: "groups" | "rows",
): Split<T>[] {
  let ordered = [...groups];
  for (const [at, { field }] of [...levels.entries()].reverse()) {
    const comparing = comparingOf(meta, field);
    ordered = sortedBy(
      ordered,
      ({ path }) => path[at],
      as === "groups"
        ? { comparing, empty: "last", choices: meta?.fields[field]?.choices }
        : { comparing, empty: "first" },
    );
  }
  return ordered;
}
