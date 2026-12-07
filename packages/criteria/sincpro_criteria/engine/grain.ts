import type { Grain, Part } from "@sincpro/criteria/criteria/grammar";
import type { Wall } from "@sincpro/criteria/engine/clock";
import { instantOf, isUtcZone, wallOf } from "@sincpro/criteria/engine/clock";
import { isCalendarDate, readInstant } from "@sincpro/criteria/engine/temporal";

/**
 * The label of the bucket a date falls into, or the value untouched when it is not a date.
 *
 * A date-time is cut on `zone` — an IANA name, UTC when none is passed. An order placed at
 * 02:00 UTC on 1 December is November in La Paz. A calendar date (`2026-12-01`) is the same
 * day in every zone and is never moved. Passing no zone keeps the UTC cut.
 *
 * @example
 * cutTo("2026-12-01T02:00:00Z", "month"); // "2026-12"
 * cutTo("2026-12-01T02:00:00Z", "month", "America/La_Paz"); // "2026-11"
 * cutTo("2026-12-01", "month", "America/La_Paz"); // "2026-12"
 */
export function cutTo(value: unknown, grain: Grain, zone?: string): unknown {
  const at = asDate(value);
  if (at === undefined) return value;
  const clock = clockOf(value, at, zone);
  switch (grain) {
    case "year":
      return String(clock.getUTCFullYear());
    case "month":
      return `${clock.getUTCFullYear()}-${pad(clock.getUTCMonth() + 1)}`;
    case "quarter":
      return `${clock.getUTCFullYear()}-Q${Math.floor(clock.getUTCMonth() / 3) + 1}`;
    case "week": {
      const [year, week] = isoWeek(clock);
      return `${year}-W${pad(week)}`;
    }
    case "day":
      return clock.toISOString().slice(0, 10);
  }
}

/**
 * The number a date part is: what the engine extracts from the column.
 *
 * UTC unless `zone` is passed, and a calendar date is never moved onto that zone — the same
 * rule as {@link cutTo}.
 *
 * @example
 * partOf("2026-03-14T15:09:26Z", "month"); // 3
 * partOf("2026-03-14", "day_of_week"); // 6 — a Saturday; Monday is 1
 * partOf("2026-12-01T02:00:00Z", "hour", "America/La_Paz"); // 22
 */
export function partOf(value: unknown, part: Part, zone?: string): number | null {
  const at = asDate(value);
  if (at === undefined) return null;
  const clock = clockOf(value, at, zone);
  switch (part) {
    case "year":
      return clock.getUTCFullYear();
    case "quarter":
      return Math.floor(clock.getUTCMonth() / 3) + 1;
    case "month":
      return clock.getUTCMonth() + 1;
    case "iso_week":
      return isoWeek(clock)[1];
    case "day_of_week":
      return ((clock.getUTCDay() + 6) % 7) + 1;
    case "day_of_month":
      return clock.getUTCDate();
    case "hour":
      return clock.getUTCHours();
  }
}

/** The half-open span of time a bucket covers. */
export interface Range {
  from: string;
  to: string;
}

/**
 * The half-open range the grain of an instant covers: `[from, to)`.
 *
 * It takes the instant itself, not the label cut from it: `"2026-01"` is a name, and the rows
 * hold instants. On a zone other than UTC the ends are that zone's local midnights, written as
 * UTC instants. A calendar date is not moved, and no zone keeps the UTC range.
 *
 * @example
 * rangeOf("2026-01-20T00:00:00.000Z", "month");
 * // {from: "2026-01-01T00:00:00.000Z", to: "2026-02-01T00:00:00.000Z"}
 * rangeOf("2026-12-15T12:00:00Z", "month", "America/La_Paz");
 * // {from: "2026-12-01T04:00:00+00:00", to: "2027-01-01T04:00:00+00:00"}
 */
export function rangeOf(value: unknown, grain: Grain, zone?: string): Range | undefined {
  const at = asDate(value);
  if (at === undefined) return undefined;
  const from = startOf(clockOf(value, at, zone), grain);
  const to = next(from, grain);
  if (!shifts(value, zone)) return { from: from.toISOString(), to: to.toISOString() };
  return { from: asUtc(from, zone), to: asUtc(to, zone) };
}

/**
 * `at` as a Date whose UTC fields are the wall clock of `zone`.
 *
 * Grains read `getUTC*`. Handing them this Date cuts the caller's calendar with the UTC
 * arithmetic, and UTC — or no zone — returns the instant unchanged.
 */
export function onClock(at: Date, zone?: string): Date {
  if (zone === undefined || isUtcZone(zone)) return at;
  const wall = wallOf(at, zone);
  return new Date(
    Date.UTC(
      wall.year,
      wall.month - 1,
      wall.day,
      wall.hour,
      wall.minute,
      wall.second,
      wall.ms,
    ),
  );
}

/** A date-time moves onto `zone`; a calendar date, and UTC, stay where they are. */
function clockOf(value: unknown, at: Date, zone: string | undefined): Date {
  if (isCalendarDate(value)) return at;
  return onClock(at, zone);
}

function shifts(value: unknown, zone: string | undefined): zone is string {
  return !isUtcZone(zone) && !isCalendarDate(value);
}

/** A wall clock whose UTC fields are the components, back as the zone's UTC instant. */
function asUtc(wallAsUtc: Date, zone: string): string {
  const wall: Wall = {
    year: wallAsUtc.getUTCFullYear(),
    month: wallAsUtc.getUTCMonth() + 1,
    day: wallAsUtc.getUTCDate(),
    hour: wallAsUtc.getUTCHours(),
    minute: wallAsUtc.getUTCMinutes(),
    second: wallAsUtc.getUTCSeconds(),
    ms: wallAsUtc.getUTCMilliseconds(),
  };
  const iso = instantOf(wall, zone).toISOString();
  return iso.endsWith(".000Z") ? `${iso.slice(0, -5)}+00:00` : `${iso.slice(0, -1)}+00:00`;
}

function asDate(value: unknown): Date | undefined {
  return readInstant(value);
}

function startOf(at: Date, grain: Grain): Date {
  const year = at.getUTCFullYear();
  switch (grain) {
    case "year":
      return new Date(Date.UTC(year, 0, 1));
    case "month":
      return new Date(Date.UTC(year, at.getUTCMonth(), 1));
    case "quarter":
      return new Date(Date.UTC(year, Math.floor(at.getUTCMonth() / 3) * 3, 1));
    case "week": {
      const day = new Date(Date.UTC(year, at.getUTCMonth(), at.getUTCDate()));
      // ISO weeks start on Monday, and `getUTCDay()` calls Sunday 0.
      const weekday = (day.getUTCDay() + 6) % 7;
      day.setUTCDate(day.getUTCDate() - weekday);
      return day;
    }
    case "day":
      return new Date(Date.UTC(year, at.getUTCMonth(), at.getUTCDate()));
  }
}

function next(from: Date, grain: Grain): Date {
  const at = new Date(from.getTime());
  switch (grain) {
    case "year":
      at.setUTCFullYear(at.getUTCFullYear() + 1);
      return at;
    case "month":
      at.setUTCMonth(at.getUTCMonth() + 1);
      return at;
    case "quarter":
      at.setUTCMonth(at.getUTCMonth() + 3);
      return at;
    case "week":
      at.setUTCDate(at.getUTCDate() + 7);
      return at;
    case "day":
      at.setUTCDate(at.getUTCDate() + 1);
      return at;
  }
}

/**
 * The ISO-8601 week a date falls in, and the year that week belongs to — which is not always
 * the date's own year: the 29th of December can be week 1 of the year after.
 *
 * A week is named after the year of its THURSDAY, which is what makes the rule work at both
 * ends of December. So: step to this week's Thursday, step to the Thursday of the week that
 * holds the 4th of January (week 1, by definition), and count the weeks between them.
 */
function isoWeek(at: Date): [number, number] {
  const thursday = thursdayOf(at);
  const firstThursday = thursdayOf(new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4)));
  const week = 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / 604800000);
  return [thursday.getUTCFullYear(), week];
}

/** The Thursday of the week a date falls in, with Monday as the first day. */
function thursdayOf(at: Date): Date {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7) + 3);
  return day;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
