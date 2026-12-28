/** An ISO date, alone or with a time, and the zone that time was read on. */
const ISO =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** A calendar day with no time: `2026-12-01`. The same day in every zone. */
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** How long a day is written, with no time after it. */
const DAY_LENGTH = 10;

/** Whether the month has the day a text writes: `Date` reads 30 February as 2 March. */
function isInCalendar(text: string): boolean {
  const day = Number(text.slice(8, 10));
  if (day <= 28) return true;
  const lastOfMonth = new Date(
    Date.UTC(Number(text.slice(0, 4)), Number(text.slice(5, 7)), 0),
  );
  return day <= lastOfMonth.getUTCDate();
}

/**
 * The instant a value names, or `undefined` when it does not name one.
 *
 * A date-time that names no zone is UTC, as the server reads one: read on the clock of the
 * machine, the same filter would answer other rows on another one.
 *
 * @example
 * readInstant("2026-03-14T15:09:26Z"); // Date
 * readInstant("2026-03-14T15:09:26"); // the same Date
 * readInstant("2026-03-14"); // Date — its midnight in UTC
 * readInstant("2026-02-30"); // undefined — no calendar has it
 * readInstant("utf-8"); // undefined — and NOT the 1st of August 2001
 */
export function readInstant(value: unknown): Date | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
  if (typeof value !== "string") return undefined;
  const written = ISO.exec(value);
  if (written === null || !isInCalendar(value)) return undefined;
  const isUnzoned = written[1] === undefined && value.length > DAY_LENGTH;
  const at = new Date((isUnzoned ? `${value}Z` : value).replace(" ", "T"));
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/** Whether a value is written as an instant. See {@link readInstant}. */
export function isInstant(value: unknown): boolean {
  return readInstant(value) !== undefined;
}

/** Whether a value is the text of a date with a time that names no zone: `2026-03-14T15:09`. */
export function isWallTime(value: unknown): value is string {
  if (typeof value !== "string" || isCalendarDate(value)) return false;
  const written = ISO.exec(value);
  return written !== null && written[1] === undefined;
}

/**
 * Whether a value is a calendar day, with no time to move onto another zone's clock.
 *
 * A date-time is an instant and a zone can change the day it falls on. A date is not: `2026-12-01`
 * is 1 December everywhere, and cutting it must not turn it into November in La Paz.
 */
export function isCalendarDate(value: unknown): value is string {
  return typeof value === "string" && CALENDAR_DATE.test(value);
}
