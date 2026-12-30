import type { Condition, Expression, Value } from "@sincpro/criteria/criteria/grammar";
import { instantOf, midnightOf, wallOf } from "@sincpro/criteria/engine/clock";
import { missing } from "@sincpro/criteria/engine/compare";
import { isCalendarDate, isInstant } from "@sincpro/criteria/engine/temporal";

/** The last instant an ISO text of four-digit years writes: where the last day there is ends. */
const LAST_INSTANT = "9999-12-31T23:59:59.999Z";

/** Whether a value is a day of the calendar and no moment. */
function isDay(value: Value): value is string {
  return isCalendarDate(value) && isInstant(value);
}

/** The instant a day starts on the clock of `timeZone`, or the one `after` that many days. */
function startOf(day: string, timeZone: string, after = 0): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const at = instantOf(wallOf(midnightOf(year, month - 1, date + after), "UTC"), timeZone);
  return at.getUTCFullYear() > 9999 ? LAST_INSTANT : at.toISOString();
}

/**
 * One condition over a date-time with each day it holds asked whole, on the clock of `timeZone`; a
 * value that says a time is that moment.
 *
 *     >  day                ->  >= the start of the next one
 *     >= day                ->  >= its start
 *     <  day                ->  <  its start
 *     <= day                ->  <  the start of the next one
 *     =  day                ->  >= its start and < the start of the next one
 *     != day                ->  <  its start or >= the start of the next one
 *     between day, day      ->  >= the start of the first and < the end of the last
 *     in [day, moment]      ->  = day, or = moment
 *     not in [day, moment]  ->  != day, and != moment
 *
 * Nothing is no member of a list.
 *
 * Context: a person who asks for «until the 31st» counts what happened that night. It is
 * sincpro_framework's `whole_days`, and both answer `tests/criteria-answers.json`.
 */
export function wholeDays(condition: Condition, timeZone: string): Expression {
  const { field, operator, value } = condition;
  const listed = (Array.isArray(value) ? value : [value]) as Value[];
  if (!listed.some(isDay)) return condition;

  if (operator === "between" && listed.length === 2) {
    const [first, last] = listed as [Value, Value];
    return {
      all: [
        { field, operator: ">=", value: isDay(first) ? startOf(first, timeZone) : first },
        isDay(last)
          ? { field, operator: "<", value: startOf(last, timeZone, 1) }
          : { field, operator: "<=", value: last },
      ],
    };
  }
  if (operator === "in" || operator === "not in") {
    const over = operator === "in" ? "=" : "!=";
    const members = listed
      .filter((one) => !missing(one))
      .map((one) => wholeDays({ field, operator: over, value: one }, timeZone));
    return operator === "in" ? { any: members } : { all: members };
  }
  if (!isDay(value)) return condition;

  const starts = startOf(value, timeZone);
  const ends = startOf(value, timeZone, 1);
  switch (operator) {
    case ">":
      return { field, operator: ">=", value: ends };
    case ">=":
    case "<":
      return { field, operator, value: starts };
    case "<=":
      return { field, operator: "<", value: ends };
    case "=":
      return {
        all: [
          { field, operator: ">=", value: starts },
          { field, operator: "<", value: ends },
        ],
      };
    case "!=":
      return {
        any: [
          { field, operator: "<", value: starts },
          { field, operator: ">=", value: ends },
        ],
      };
    default:
      return condition;
  }
}
