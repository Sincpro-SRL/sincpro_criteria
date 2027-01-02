import type {
  AnyRecord,
  Fields,
  Measure,
  MeasureFunction,
} from "@sincpro/criteria/criteria/grammar";
import { InvalidCriteria, MEASURE_FUNCTIONS } from "@sincpro/criteria/criteria/grammar";

/**
 * A measure that says which field it works out.
 *
 * **It is what refuses a misspelt one wherever it lands.** TypeScript reads a call's argument
 * before it knows what record the rest of it is about: in
 * `chart({from: sales, measures: {sold: measure.sum("amuont")}})` — a component's props are one
 * argument too — nothing says yet that it is a sale, and a measure of any record would fit in any.
 * One that says its field is checked when the record is known.
 */
export type MeasureOf<T, Field extends Fields<T>> = Measure<T> & { field: Field };

/**
 * The five numbers a group can answer.
 *
 * A namespace and not five loose exports because `sum`, `min`, `max` and `count` are names
 * every codebase already has: `measure.` says whose they are, and offers the five as soon as
 * the dot is typed.
 */
export const measure = {
  /** Every value added up. */
  sum<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "sum", field };
  },

  /** The mean of the values that are there — an empty one is left out, not counted as zero. */
  avg<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "avg", field };
  },

  /** The smallest value. */
  min<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "min", field };
  },

  /** The largest value. */
  max<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "max", field };
  },

  /**
   * How many DIFFERENT values this field holds — "how many customers", not how many rows.
   *
   * @example
   * measure.countDistinct("partner_id")
   */
  countDistinct<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "count_distinct", field };
  },

  /**
   * The value at a fraction of the sorted values, interpolating between the two it falls
   * between — what a database calls `percentile_cont`.
   *
   * **Not every engine computes it**: SQLite has no percentile, and the repository refuses it
   * by name rather than letting it reach the database. Over rows in hand it always works.
   *
   * @param fraction - between 0 and 1: `0.95` is a P95
   */
  percentile<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
    fraction: number,
  ): MeasureOf<T, Field> {
    return { function: "percentile", field, argument: fraction };
  },

  /**
   * The middle value: the 0.5 percentile, which takes no argument. Not every engine computes it
   * — SQLite has no percentile, and the repository refuses it there by name.
   */
  median<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "median", field };
  },

  /** Whether every row of the group holds `true`. A boolean field only. */
  boolAnd<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "bool_and", field };
  },

  /** Whether any row of the group holds `true`. A boolean field only. */
  boolOr<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "bool_or", field };
  },

  /**
   * How many rows hold a value in this field.
   *
   * Not how many rows the group has — every bucket answers that as `count` without being
   * asked. This one counts the rows where the field is not empty, which is the question "how
   * many of these have a producer".
   */
  count<T = AnyRecord, Field extends Fields<NoInfer<T>> = Fields<T>>(
    field: Field,
  ): MeasureOf<T, Field> {
    return { function: "count", field };
  },
} as const;

/**
 * A measure as it may be written: the object, or the pair a hand-written JSON carries.
 *
 * @throws {InvalidCriteria} when it is neither.
 */
export function readMeasure<T = AnyRecord>(written: unknown): Measure<T> {
  if (Array.isArray(written)) {
    const [asked, field] = written as [unknown, unknown];
    if (typeof asked !== "string" || typeof field !== "string" || !isMeasureFunction(asked)) {
      throw new InvalidCriteria(
        `a measure is written {function, field}, or as the pair ["sum", "row_count"]; got ${JSON.stringify(written)}`,
      );
    }
    return { function: asked, field: field as Fields<T> };
  }

  const one = written as { function?: unknown; field?: unknown } | null;
  if (one === null || typeof one !== "object" || typeof one.field !== "string") {
    throw new InvalidCriteria(
      `a measure is written {function, field}; got ${JSON.stringify(written)}`,
    );
  }
  if (typeof one.function !== "string" || !isMeasureFunction(one.function)) {
    throw new InvalidCriteria(
      `'${String(one.function)}' is not a measure; use one of ${MEASURE_FUNCTIONS.join(", ")}`,
    );
  }

  const argument = (one as { argument?: unknown }).argument;
  if (one.function === "percentile") {
    if (typeof argument !== "number" || !(argument > 0 && argument < 1)) {
      throw new InvalidCriteria(
        "a percentile is cut at a fraction between 0 and 1, e.g. 0.5 for the median; got " +
          JSON.stringify(argument),
      );
    }
    return { function: one.function, field: one.field as Fields<T>, argument };
  }
  if (argument !== undefined) {
    throw new InvalidCriteria(`'${one.function}' takes no argument`);
  }
  return { function: one.function, field: one.field as Fields<T> };
}

/** Whether a string is one of the functions the engine computes. */
export function isMeasureFunction(written: string): written is MeasureFunction {
  return (MEASURE_FUNCTIONS as readonly string[]).includes(written);
}
