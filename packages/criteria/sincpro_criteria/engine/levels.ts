import type { AnyRecord, Level } from "@sincpro/criteria/criteria/grammar";
import { isExact, keyOf, sortedBy } from "@sincpro/criteria/engine/compare";
import { cutTo, partOf } from "@sincpro/criteria/engine/grain";
import type { Meta } from "@sincpro/criteria/meta/meta";

/** The rows that fall in one group: its value at each level, from the first to the deepest. */
export interface Split<T> {
  path: unknown[];
  rows: T[];
}

/**
 * The group a row falls in at a level: the value of its field, or the date in it cut to the unit of
 * time or the part the level asks for. A row with no value is in the empty group, `null`.
 *
 * Only a date-time moves onto `zone`: a day is the same one everywhere, and a text that writes a
 * date names no instant.
 */
function groupOf<T>(
  row: T,
  level: Level<T>,
  meta: Meta | undefined,
  zone: string | undefined,
): unknown {
  const raw = (row as AnyRecord)[level.field];
  const type = meta?.fields[level.field]?.type;
  const clock = type === "date" || type === "text" ? undefined : zone;
  if (level.part != null) return partOf(raw, level.part, clock);
  return (level.grain == null ? raw : cutTo(raw, level.grain, clock)) ?? null;
}

/**
 * The rows split by every level at once, as a `GROUP BY` over them all: each group once, in the
 * order its first row came, and its rows in the order they came.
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
  const exact = levels.map((level) => isExact(meta, level.field));
  const held = new Map<string, Split<T>>();
  for (const row of rows) {
    const path = levels.map((level) => groupOf(row, level, meta, zone));
    const key = path.map((value, at) => keyOf(value, exact[at])).join("\u0000");
    const group = held.get(key);
    if (group === undefined) held.set(key, { path, rows: [row] });
    else group.rows.push(row);
  }
  return [...held.values()];
}

/** The groups in the order of their values, level by level, the empty one at the end `empty` says. */
export function inOrderOf<T>(
  groups: readonly Split<T>[],
  levels: readonly Level<T>[],
  meta: Meta | undefined,
  empty: "first" | "last",
): Split<T>[] {
  let ordered = [...groups];
  for (const [at, { field }] of [...levels.entries()].reverse()) {
    const exact = isExact(meta, field);
    ordered = sortedBy(ordered, ({ path }) => path[at], { exact, empty });
  }
  return ordered;
}
