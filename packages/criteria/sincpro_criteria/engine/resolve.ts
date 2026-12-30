import { isDynamic } from "@sincpro/criteria/criteria/dynamic";
import { isAll, isAny } from "@sincpro/criteria/criteria/expression";
import type { Filter } from "@sincpro/criteria/criteria/filter";
import { isTriple } from "@sincpro/criteria/criteria/filter";
import type {
  AnyRecord,
  Condition,
  Expression,
  FromContext,
  Grain,
  Now,
  Param,
  Period,
  PERIODS,
  Span,
  Today,
  Value,
} from "@sincpro/criteria/criteria/grammar";
import { InvalidCriteria, UNITS } from "@sincpro/criteria/criteria/grammar";
import type { Wall } from "@sincpro/criteria/engine/clock";
import { instantOf, isUtcZone, midnightOf, wallOf } from "@sincpro/criteria/engine/clock";
import {
  isCalendarDate,
  isInstant,
  isWallTime,
  readInstant,
} from "@sincpro/criteria/engine/temporal";
import { wholeDays } from "@sincpro/criteria/engine/whole_days";
import type { FieldType, Meta } from "@sincpro/criteria/meta/meta";

/**
 * What a dynamic value needs to become a literal: the instant, the timezone, and where to read.
 *
 * Every field is optional and the defaults are the engine's: the moment of the call, UTC,
 * Monday as the first weekday, and nothing in the context. The server builds this from its own
 * clock and its own context; a client that resolves locally — a form hint, rows it already
 * holds — builds one of its own, and what it reads stays on the client.
 */
export interface ResolutionContext {
  /** The instant, read once: every value of one filter agrees on it. Pass it to pin the day. */
  now?: Date;

  /** An IANA name (`"America/La_Paz"`); only decides where a calendar boundary falls. */
  timeZone?: string;

  /** The weekday a week begins on, 0 being Monday. */
  weekStartsOn?: number;

  /** What `{"$": "context", "key"}` reads: the server's own context. */
  context?: Record<string, unknown>;

  /** What `{"$": "param", "name"}` reads: what the caller supplied for this call. */
  params?: Record<string, unknown>;
}

/** What a value is once its anchor is read: a day with no time, or an instant. */
type Anchor = { date: Wall } | { at: Date };

interface Settled {
  now: Date;
  timeZone: string;
  weekStartsOn: number;
  context: Record<string, unknown>;
  params: Record<string, unknown>;
}

const NAMED_STARTS: Record<(typeof PERIODS)[number], [Grain, number]> = {
  today: ["day", 0],
  yesterday: ["day", -1],
  tomorrow: ["day", 1],
  this_week: ["week", 0],
  last_week: ["week", -1],
  next_week: ["week", 1],
  this_month: ["month", 0],
  last_month: ["month", -1],
  next_month: ["month", 1],
  this_quarter: ["quarter", 0],
  last_quarter: ["quarter", -1],
  next_quarter: ["quarter", 1],
  this_year: ["year", 0],
  last_year: ["year", -1],
  next_year: ["year", 1],
};

const ONE_OF: Record<Grain, Span> = {
  day: { days: 1 },
  week: { weeks: 1 },
  month: { months: 1 },
  quarter: { months: 3 },
  year: { years: 1 },
};

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function daysIn(year: number, month: number): number {
  return midnightOf(year, month, 0).getUTCDate();
}

function plain(year: number, month: number, day: number): Wall {
  const at = midnightOf(year, month - 1, day);
  return {
    year: at.getUTCFullYear(),
    month: at.getUTCMonth() + 1,
    day: at.getUTCDate(),
    hour: 0,
    minute: 0,
    second: 0,
    ms: 0,
  };
}

/** The day a wall clock shows, with no time. */
function dateOnly(wall: Wall): Wall {
  return plain(wall.year, wall.month, wall.day);
}

function weekdayOf(wall: Wall): number {
  return (midnightOf(wall.year, wall.month - 1, wall.day).getUTCDay() + 6) % 7;
}

/** A day moved by months and years first, a month end clamped, then by days and weeks. */
function onCalendar(wall: Wall, span: Span): Wall {
  const index =
    wall.year * 12 + (wall.month - 1) + (span.months ?? 0) + 12 * (span.years ?? 0);
  const year = Math.floor(index / 12);
  const month = (((index % 12) + 12) % 12) + 1;
  const day = Math.min(wall.day, daysIn(year, month));
  const moved = plain(year, month, day + (span.days ?? 0) + 7 * (span.weeks ?? 0));
  return { ...moved, hour: wall.hour, minute: wall.minute, second: wall.second, ms: wall.ms };
}

/** The start of the calendar unit a day falls in, with no time. */
function snapped(wall: Wall, grain: Grain, weekStartsOn: number): Wall {
  switch (grain) {
    case "day":
      return plain(wall.year, wall.month, wall.day);
    case "week":
      return plain(
        wall.year,
        wall.month,
        wall.day - ((weekdayOf(wall) - weekStartsOn + 7) % 7),
      );
    case "month":
      return plain(wall.year, wall.month, 1);
    case "quarter":
      return plain(wall.year, 3 * Math.floor((wall.month - 1) / 3) + 1, 1);
    case "year":
      return plain(wall.year, 1, 1);
  }
}

function scaled(unit: Span, times: number): Span {
  const out: Span = {};
  for (const name of UNITS) {
    if (unit[name] !== undefined) out[name] = (unit[name] as number) * times;
  }
  return out;
}

function dateText(wall: Wall): string {
  return `${pad(wall.year, 4)}-${pad(wall.month)}-${pad(wall.day)}`;
}

/** A day moved by a span. Calendar units follow the wall clock; hours and minutes are elapsed. */
function moved(anchor: Anchor, span: Span, settled: Settled): Anchor {
  if ("date" in anchor) {
    if (span.hours || span.minutes) {
      throw new InvalidCriteria("a date has no hours or minutes; use `now` to move by them");
    }
    return { date: onCalendar(anchor.date, span) };
  }
  const wall = onCalendar(wallOf(anchor.at, settled.timeZone), span);
  const elapsed = ((span.hours ?? 0) * 60 + (span.minutes ?? 0)) * 60000;
  return { at: new Date(instantOf(wall, settled.timeZone).getTime() + elapsed) };
}

function snappedAnchor(anchor: Anchor, grain: Grain, settled: Settled): Anchor {
  if ("date" in anchor) return { date: snapped(anchor.date, grain, settled.weekStartsOn) };
  const start = snapped(wallOf(anchor.at, settled.timeZone), grain, settled.weekStartsOn);
  return { at: instantOf(start, settled.timeZone) };
}

/** A path of names with dots read from what the server holds, or a refusal naming it. */
function readPath(source: Record<string, unknown>, path: string, what: string): unknown {
  let found: unknown = source;
  for (const step of path.split(".")) {
    if (
      found === null ||
      typeof found !== "object" ||
      Array.isArray(found) ||
      !(step in (found as Record<string, unknown>))
    ) {
      throw new InvalidCriteria(`${what} has no '${path}'`);
    }
    found = (found as Record<string, unknown>)[step];
  }
  return found;
}

/** A value that has to be a date: itself, or the ISO text a context may hold it as. */
function dateRead(given: unknown): Anchor {
  const at = readInstant(given);
  if (at === undefined) {
    throw new InvalidCriteria(
      `a value that is moved or snapped is not a date: ${String(given)}`,
    );
  }
  return isCalendarDate(given) ? { date: wallOf(at, "UTC") } : { at };
}

function settle(resolution: ResolutionContext): Settled {
  return {
    now: resolution.now ?? new Date(),
    timeZone: resolution.timeZone ?? "UTC",
    weekStartsOn: resolution.weekStartsOn ?? 0,
    context: resolution.context ?? {},
    params: resolution.params ?? {},
  };
}

function anchorOf(value: Today | Now | FromContext | Param, settled: Settled): unknown {
  switch (value.$) {
    case "today":
      return { date: dateOnly(wallOf(settled.now, settled.timeZone)) } satisfies Anchor;
    case "now":
      return { at: settled.now } satisfies Anchor;
    case "context":
      return readPath(settled.context, value.key, "the context");
    case "param":
      return readPath(settled.params, value.name, "the parameters");
  }
}

/** The literal a dynamic value stands for, asked of a field of `type`. */
function valueOf(
  value: Today | Now | FromContext | Param,
  settled: Settled,
  type: FieldType | undefined,
): Value {
  const read = anchorOf(value, settled);
  const isClock = value.$ === "today" || value.$ === "now";
  const isMoved = value.plus !== undefined || value.start_of !== undefined;
  if (!isClock && !isMoved && !(read instanceof Date)) {
    return onItsClock(read as Value, settled, type);
  }
  let anchor = isClock ? (read as Anchor) : dateRead(read);
  if (value.plus !== undefined) anchor = moved(anchor, value.plus, settled);
  if (value.start_of !== undefined) anchor = snappedAnchor(anchor, value.start_of, settled);
  return written(anchor, settled, type);
}

/**
 * A day or an instant as a field of `type` holds it, on the clock of the resolution: a day asked of
 * a date-time is its midnight there, and an instant asked of a date is the day it falls on there.
 * Any other field, or one nobody described, gets what was read.
 *
 *     the 10th, in La Paz   ->  "2026-01-10", or "2026-01-10T04:00:00.000Z" for a date-time
 *     02:00Z on the 10th    ->  "2026-01-10T02:00:00.000Z", or "2026-01-09" for a date
 */
function written(anchor: Anchor, settled: Settled, type: FieldType | undefined): string {
  if ("date" in anchor) {
    if (type !== "datetime") return dateText(anchor.date);
    return instantOf(anchor.date, settled.timeZone).toISOString();
  }
  if (type !== "date") return anchor.at.toISOString();
  return dateText(wallOf(anchor.at, settled.timeZone));
}

/**
 * Whether what a value says to a field of `type` depends on a clock: a day asked of a date-time,
 * which starts at another instant in each zone, or a moment asked of a date.
 */
function asksAClock(value: unknown, type: FieldType | undefined): boolean {
  if (type !== "datetime" && type !== "date") return false;
  return isInstant(value) && isCalendarDate(value) === (type === "datetime");
}

/**
 * A literal as a field of `type` holds it, on the clock of the resolution ({@link written}). A
 * moment asked of a date is the day it writes when it says no zone, and when the clock is UTC, the
 * one there is when nobody said theirs.
 *
 *     "2026-01-10" over a date-time, in La Paz       ->  "2026-01-10T04:00:00.000Z"
 *     "2026-01-10T02:00:00Z" over a date, there      ->  "2026-01-09"
 *     "2026-01-10T00:30:00+04:00" over a date, UTC   ->  "2026-01-10"
 */
function onItsClock(value: Value, settled: Settled, type: FieldType | undefined): Value {
  if (!asksAClock(value, type)) return value;
  const isAsWritten = type === "date" && (isWallTime(value) || isUtcZone(settled.timeZone));
  return isAsWritten && typeof value === "string"
    ? value.slice(0, 10)
    : written(dateRead(value), settled, type);
}

/** The `[start, end)` a period covers, in days of the timezone. */
function rangeOf(period: Period, settled: Settled): [Wall, Wall] {
  const today = dateOnly(wallOf(settled.now, settled.timeZone));
  const day = (wall: Wall, span: Span): Wall => onCalendar(wall, span);

  if ("name" in period) {
    const [grain, away] = NAMED_STARTS[period.name];
    const unit = ONE_OF[grain];
    const start = snapped(day(today, scaled(unit, away)), grain, settled.weekStartsOn);
    return [start, day(start, unit)];
  }

  const unit = ONE_OF[period.unit];
  const current = snapped(today, period.unit, settled.weekStartsOn);
  const units = (amount: number): Wall => day(current, scaled(unit, amount));
  const including = period.include_current === true;
  if (period.last !== undefined) {
    return [units(-(including ? period.last - 1 : period.last)), units(including ? 1 : 0)];
  }
  const next = period.next as number;
  return [units(including ? 0 : 1), units(next + (including ? 0 : 1))];
}

function itemOf(
  value: Value,
  field: string,
  settled: Settled,
  type: FieldType | undefined,
): Value {
  if (isDynamic(value) && value.$ === "period") {
    throw new InvalidCriteria(
      `a period is a range and cannot be one item of a list; '${field}' asked for it so`,
    );
  }
  if (!isDynamic(value)) return onItsClock(value, settled, type);
  return value.$ === "field" ? value : valueOf(value, settled, type);
}

/**
 * One condition with its dynamic values read; a period becomes the two bounds it stands for. A day
 * asked of a date-time stays the day it is: which of its instants is asked, its operator says
 * ({@link wholeDays}).
 */
function resolved(
  condition: Condition,
  settled: Settled,
  type: FieldType | undefined,
): Expression {
  const { field, value } = condition;
  if (isDynamic(value) && value.$ === "period") {
    if (condition.operator !== "between") {
      throw new InvalidCriteria(
        `a period is a range and takes the operator 'between'; ` +
          `'${field}' asked it with '${condition.operator}'`,
      );
    }
    const [start, end] = rangeOf(value, settled);
    return {
      all: [
        { field, operator: ">=", value: written({ date: start }, settled, type) },
        { field, operator: "<", value: written({ date: end }, settled, type) },
      ],
    };
  }
  const asked = type === "datetime" ? undefined : type;
  const read = Array.isArray(value)
    ? value.map((one) => itemOf(one, field, settled, asked))
    : itemOf(value, field, settled, asked);
  return { ...condition, value: read };
}

/**
 * Whether a filter holds a value that is read before any row is, anywhere in it: a dynamic one —
 * alone or as an item of a list; a column against another (`field`) is the row's own —, or, with
 * the model's `meta`, one that depends on a clock ({@link asksAClock}).
 */
export function readsBeforeTheRow<T = AnyRecord>(filter: Filter<T>, meta?: Meta): boolean {
  const inside = (part: Filter<T>): boolean => readsBeforeTheRow(part, meta);
  if (!isTriple(filter)) {
    if ("all" in filter) return filter.all.some(inside);
    if ("any" in filter) return filter.any.some(inside);
    if ("negate" in filter) return inside(filter.negate);
    if ("through" in filter) {
      const related = meta?.fields[filter.through]?.definition ?? undefined;
      return readsBeforeTheRow(filter.selection, related);
    }
  }
  const value = isTriple(filter) ? filter[2] : filter.value;
  const type = meta?.fields[isTriple(filter) ? filter[0] : filter.field]?.type;
  const isRead = (one: Value): boolean =>
    isDynamic(one) ? one.$ !== "field" : asksAClock(one, type);
  return Array.isArray(value) ? value.some(isRead) : isRead(value);
}

/**
 * Whether any condition of the tree holds a value that is read before any row is — alone or as
 * an item of a list. A column against another (`field`) is the row's own, so it does not count.
 *
 * @example
 * hasDynamicValues({ field: "due", operator: "<", value: { $: "today" } }); // true
 */
export function hasDynamicValues<T = AnyRecord>(
  expression: Expression<T> | undefined,
): boolean {
  return expression !== undefined && readsBeforeTheRow(expression);
}

/** The same tree with each condition read by the type of its field, as the model of its own record
 *  describes it. */
function rebuilt(
  expression: Expression,
  meta: Meta | undefined,
  read: (condition: Condition, type: FieldType | undefined) => Expression,
): Expression {
  const inner = (part: Expression): Expression => rebuilt(part, meta, read);
  if ("field" in expression) return read(expression, meta?.fields[expression.field]?.type);
  if (isAll(expression)) return { all: expression.all.map(inner) };
  if (isAny(expression)) return { any: expression.any.map(inner) };
  if ("through" in expression) {
    const related = meta?.fields[expression.through]?.definition ?? undefined;
    return {
      through: expression.through,
      selection: rebuilt(expression.selection, related, read),
    };
  }
  return { negate: inner(expression.negate) };
}

/**
 * The same filter with its dynamic values read and its days still days: what the model is asked
 * whether it can answer, before {@link withWholeDays} writes a day as its two instants.
 *
 * @throws {InvalidCriteria} when a value cannot be read.
 */
export function withValuesRead<T = AnyRecord>(
  expression: Expression<T> | undefined,
  resolution: ResolutionContext,
  meta: Meta | undefined,
): Expression<T> | undefined {
  if (expression === undefined || !readsBeforeTheRow(expression, meta)) return expression;
  const settled = settle(resolution);
  return rebuilt(expression as Expression, meta, (condition, type) =>
    resolved(condition, settled, type),
  ) as Expression<T>;
}

/** The same filter with each day asked of a date-time whole, on the clock of the resolution. */
export function withWholeDays<T = AnyRecord>(
  expression: Expression<T> | undefined,
  resolution: ResolutionContext,
  meta: Meta | undefined,
): Expression<T> | undefined {
  if (expression === undefined || !readsBeforeTheRow(expression, meta)) return expression;
  const { timeZone } = settle(resolution);
  return rebuilt(expression as Expression, meta, (condition, type) =>
    type === "datetime" ? wholeDays(condition, timeZone) : condition,
  ) as Expression<T>;
}

/**
 * The same filter with every dynamic value replaced by the literal it stands for.
 *
 * The tree stays symbolic until it is used, and the server is the one that resolves it: with its
 * own clock, its own timezone and its own context. This is the same step for a client that
 * answers a filter over rows it already holds. Dates come out as `YYYY-MM-DD` and instants as
 * UTC ISO text, which is what the engine writes. With the model's `meta`, each comes out as its
 * field holds it, and so does a day or a moment written in the filter: a day asked of a date-time
 * is the whole of that day on the clock of `timeZone`, and a moment asked of a date is the day it is
 * there.
 *
 * A tree with nothing to read is handed back as it came. What cannot be read — a context key
 * that is absent, a period asked with `=` — is refused naming it, because a filter that quietly
 * dropped the condition would bring back more than was asked for.
 *
 * @example
 * resolve(
 *   { field: "due", operator: "<", value: { $: "today" } },
 *   { now: new Date("2026-10-12T15:30:00Z") },
 * );
 * // { field: "due", operator: "<", value: "2026-10-12" }
 *
 * @throws {InvalidCriteria} when a value cannot be read.
 */
export function resolve<T = AnyRecord>(
  expression: Expression<T> | undefined,
  resolution: ResolutionContext = {},
  meta?: Meta,
): Expression<T> | undefined {
  return withWholeDays(withValuesRead(expression, resolution, meta), resolution, meta);
}
