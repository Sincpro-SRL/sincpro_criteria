import { conditionsOf, isAll } from "@sincpro/criteria/criteria/expression";
import type { AnyRecord, Expression, Level } from "@sincpro/criteria/criteria/grammar";
import { InvalidCriteria } from "@sincpro/criteria/criteria/grammar";
import { onClock, periodsOf } from "@sincpro/criteria/engine/grain";
import { readInstant } from "@sincpro/criteria/engine/temporal";
import type { FieldMeta } from "@sincpro/criteria/meta/meta";

/** The numbers each part can take, for the groups a `fill` lists; a year has no fixed range. */
const PART_RANGES: Record<string, readonly [number, number] | undefined> = {
  quarter: [1, 4],
  month: [1, 12],
  iso_week: [1, 53],
  day_of_week: [1, 7],
  day_of_month: [1, 31],
  hour: [0, 23],
};

/** What every row must meet: the parts of an `all`, and of the ones inside it — a range is an `all`
 *  of its two ends —, or the expression alone. */
function metByEveryRow(expression: Expression): Expression[] {
  return isAll(expression) ? expression.all.flatMap(metByEveryRow) : [expression];
}

/**
 * The range a filter holds a date field to, `[low, high)`, when it bounds BOTH ends.
 *
 * Only what every row must meet counts ({@link metByEveryRow}), and `between` is closed at both
 * ends, so its upper bound is nudged to the instant after it. Of several bounds, the range is the
 * one that meets them all.
 */
function boundsOf(
  expression: Expression | undefined,
  field: string,
): [Date, Date] | undefined {
  if (expression === undefined) return undefined;
  const lows: number[] = [];
  const highs: number[] = [];
  for (const part of metByEveryRow(expression)) {
    for (const one of conditionsOf(part)) {
      if (one.field !== field || part !== one) continue;
      const at = (value: unknown): number => {
        const read = readInstant(value);
        if (read === undefined) {
          throw new InvalidCriteria(`a date range is bounded by dates; got ${String(value)}`);
        }
        return read.getTime();
      };
      if (one.operator === ">=" || one.operator === ">") lows.push(at(one.value));
      else if (one.operator === "<") highs.push(at(one.value));
      else if (one.operator === "<=") highs.push(at(one.value) + 1);
      else if (one.operator === "between" && Array.isArray(one.value)) {
        lows.push(at(one.value[0]));
        highs.push(at(one.value[1]) + 1);
      }
    }
  }
  if (lows.length === 0 || highs.length === 0) return undefined;
  return [new Date(Math.max(...lows)), new Date(Math.min(...highs))];
}

/**
 * The bounds as the clock the groups are cut on reads them. A date is the same day everywhere,
 * so only a date-time moves. UTC, and no zone, leave the instants as they are.
 */
function walked(
  span: [Date, Date] | undefined,
  field: FieldMeta,
  zone: string | undefined,
): [Date, Date] | undefined {
  if (span === undefined || field.type !== "datetime") return span;
  return [onClock(span[0], zone), onClock(span[1], zone)];
}

/**
 * Every value a level can take, in ascending order — what `fill` lists so a group with no rows is
 * still a group.
 *
 * A date grain, and a year part, need the filter to bound the field at both ends: an axis with no
 * ends has no «every». A level with no choices to list is refused, naming what can be filled.
 *
 * @example
 * axisValues({ field: "status", fill: true }, statusMeta, undefined); // ["open", "paid", "overdue"]
 * axisValues({ field: "at", part: "month", fill: true }, atMeta, undefined); // 1 … 12
 */
export function axisValues<T = AnyRecord>(
  level: Pick<Level<T>, "field" | "part" | "grain" | "fill">,
  field: FieldMeta,
  where: Expression<T> | undefined,
  zone?: string,
): unknown[] {
  if (level.part != null) {
    const known = PART_RANGES[level.part];
    if (known !== undefined) {
      return Array.from({ length: known[1] - known[0] + 1 }, (_, index) => known[0] + index);
    }
    const span = walked(boundsOf(where as Expression | undefined, level.field), field, zone);
    if (span === undefined) {
      throw new InvalidCriteria(
        `'${level.field}' filled by year needs the filter to bound it at both ends`,
      );
    }
    const last = new Date(span[1].getTime() - 1).getUTCFullYear();
    return Array.from(
      { length: last - span[0].getUTCFullYear() + 1 },
      (_, index) => span[0].getUTCFullYear() + index,
    );
  }

  if (level.grain != null) {
    const span = walked(boundsOf(where as Expression | undefined, level.field), field, zone);
    if (span === undefined) {
      throw new InvalidCriteria(
        `'${level.field}' filled by ${level.grain} needs the filter to bound it at both ends: ` +
          "the groups of an axis with no ends cannot be listed",
      );
    }
    return periodsOf(...span, level.grain);
  }

  if (field.type === "boolean") return [false, true];
  if (field.choices !== undefined && field.choices.length > 0) return [...field.choices];
  throw new InvalidCriteria(
    `'${level.field}' cannot be filled: it has no choices to list. Fill an enum, a boolean, a ` +
      "date part, or a date grain that the filter bounds",
  );
}
