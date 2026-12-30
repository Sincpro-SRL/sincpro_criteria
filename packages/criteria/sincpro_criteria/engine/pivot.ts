import type { WrittenLevel } from "@sincpro/criteria/criteria/builder";
import { readLevel } from "@sincpro/criteria/criteria/builder";
import type { AnyRecord, Level, Measure } from "@sincpro/criteria/criteria/grammar";
import { keyOf } from "@sincpro/criteria/engine/compare";
import { inOrderOf, splitBy } from "@sincpro/criteria/engine/levels";
import { measured } from "@sincpro/criteria/engine/measure";
import type { Meta } from "@sincpro/criteria/meta/meta";
import type { Pivot, PivotCell } from "@sincpro/criteria/page/page";

/** The two axes of a pivot, and the numbers folded where they cross. */
export interface Axes<T = AnyRecord> {
  rows: WrittenLevel<T>[];
  columns: WrittenLevel<T>[];
  measures?: Record<string, Measure<T>>;
}

/**
 * A pivot over rows already filtered — whoever holds the criteria applies it first, the same
 * way a grouping receives the rows it is going to split.
 *
 * `rows` and `columns` hold every key that appeared, in the order of their values — a choice where
 * the model declares it — and the empty one last, so a client renders the grid without scanning the
 * cells; `cells` holds only the
 * crossings that have rows, because a pivot is mostly holes. The margins are folded from the
 * rows and never added up from the cells: an average of averages is not an average.
 *
 * With the model's `meta`, a decimal field is folded digit by digit, and a day is never moved onto
 * the clock of `zone`.
 *
 * @example
 * pivotOf(rows, {
 *   rows: ["encoding"],
 *   columns: [{ field: "registered_at", grain: "month" }],
 *   measures: { rows: measure.sum("row_count") },
 * });
 *
 * @example
 * // the month is the caller's; UTC when no zone is passed
 * pivotOf(rows, { rows: ["encoding"], columns: [["placed_at", "month"]] }, "America/La_Paz");
 */
export function pivotOf<T = AnyRecord>(
  rows: readonly T[],
  axes: Axes<T>,
  zone?: string,
  meta?: Meta,
): Pivot {
  const down = axes.rows.map((one) => readLevel<T>(one));
  const across = axes.columns.map((one) => readLevel<T>(one));

  /** One `GROUP BY` over whichever axes are handed in. */
  const cellsOf = (byRow: Level<T>[], byColumn: Level<T>[]): PivotCell[] => {
    const levels = [...byRow, ...byColumn];
    const groups = splitBy(rows, levels, meta, zone);
    return inOrderOf(groups, levels, meta, "groups").map(({ path, rows: mine }) => ({
      row: path.slice(0, byRow.length),
      column: path.slice(byRow.length),
      count: mine.length,
      measures: measured(mine, axes.measures, meta),
    }));
  };

  const rowMargin = cellsOf(down, []);
  const columnMargin = cellsOf([], across);
  return {
    rows: rowMargin.map((cell) => cell.row),
    columns: columnMargin.map((cell) => cell.column),
    cells: cellsOf(down, across),
    row_margin: rowMargin,
    column_margin: columnMargin,
    total: {
      row: [],
      column: [],
      count: rows.length,
      measures: measured(rows, axes.measures, meta),
    },
  };
}

/**
 * The cell where one row key crosses one column key, or `undefined` when nothing fell there. The
 * keys are the ones `rows` and `columns` list, as they are written there.
 *
 * @example
 * cellOf(pivot, ["utf-8"], ["2026-01"])?.count;
 */
export function cellOf(
  pivot: Pivot,
  row: readonly unknown[],
  column: readonly unknown[],
): PivotCell | undefined {
  const wanted = keyOf([row, column], "text");
  return pivot.cells.find((cell) => keyOf([cell.row, cell.column], "text") === wanted);
}
