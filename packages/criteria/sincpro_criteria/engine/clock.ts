import { InvalidCriteria } from "@sincpro/criteria/criteria/grammar";

/**
 * A moment as a wall clock shows it, with no zone left on it.
 *
 * One reading of a timezone, shared by a grain (`cutTo`) and by a dynamic value (`today`),
 * so the two cannot disagree about which day an instant falls on.
 */
export interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  ms: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Whether `zone` reads every instant as UTC does. No zone is UTC: the cut nothing asked to move. */
export function isUtcZone(zone: string | undefined): boolean {
  return zone === undefined || zone === "UTC" || zone === "Etc/UTC";
}

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (found === undefined) {
    try {
      found = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
      });
    } catch {
      throw new InvalidCriteria(`'${timeZone}' is not a timezone name`);
    }
    formatters.set(timeZone, found);
  }
  return found;
}

/** What the wall clock of a timezone shows at an instant. UTC is the instant's own fields. */
export function wallOf(at: Date, timeZone: string): Wall {
  if (timeZone === "UTC") {
    return {
      year: at.getUTCFullYear(),
      month: at.getUTCMonth() + 1,
      day: at.getUTCDate(),
      hour: at.getUTCHours(),
      minute: at.getUTCMinutes(),
      second: at.getUTCSeconds(),
      ms: at.getUTCMilliseconds(),
    };
  }
  const read: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(at)) {
    if (part.type !== "literal") read[part.type] = Number(part.value);
  }
  // Some engines name midnight hour 24. It is hour 0 of the day they already stepped to.
  const hour = read.hour === 24 ? 0 : read.hour;
  return {
    year: read.year as number,
    month: read.month as number,
    day: read.day as number,
    hour: hour as number,
    minute: read.minute as number,
    second: read.second as number,
    ms: at.getUTCMilliseconds(),
  };
}

/**
 * The midnight a day starts at in UTC, its month from 0 as a `Date` counts them; a day or a month
 * past the end runs over into the next, and day 0 is the last one of the month before.
 *
 * `Date.UTC` reads the year 99 as 1999: here a year is the one it says.
 */
export function midnightOf(year: number, month: number, day = 1): Date {
  const at = new Date(0);
  at.setUTCFullYear(year, month, day);
  return at;
}

/** A day in milliseconds: no zone changes its clock twice in two of them. */
const DAY = 24 * 60 * 60 * 1000;

/** The UTC milliseconds of a wall clock read as if it were UTC — the guess an offset corrects. */
export function asUtcMs(wall: Wall): number {
  const day = midnightOf(wall.year, wall.month - 1, wall.day);
  return day.setUTCHours(wall.hour, wall.minute, wall.second, wall.ms);
}

/**
 * The instant a wall clock shows in a timezone.
 *
 * Context: at a clock change an hour is shown twice or never. Shown twice, it is the first of the
 * two; never shown, it is read on the clock there was before — a midnight that is skipped is the
 * first instant of its day —, as the server reads it.
 */
export function instantOf(wall: Wall, timeZone: string): Date {
  const guess = asUtcMs(wall);
  if (isUtcZone(timeZone)) return new Date(guess);
  const offsetAt = (ms: number): number => asUtcMs(wallOf(new Date(ms), timeZone)) - ms;
  const before = guess - offsetAt(guess - DAY);
  const after = guess - offsetAt(guess + DAY);
  const isShown = (at: number): boolean => guess - offsetAt(at) === at;
  return new Date(!isShown(before) && isShown(after) ? after : before);
}
