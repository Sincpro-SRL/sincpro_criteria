import type { AnyRecord, Criteria } from "@sincpro/criteria/criteria/grammar";
import type { Clock } from "@sincpro/criteria/engine/answer";
import { answer, answerGroups, answerPivot } from "@sincpro/criteria/engine/answer";
import type { Axes } from "@sincpro/criteria/engine/pivot";
import { describeRows } from "@sincpro/criteria/meta/describe";
import type { Meta } from "@sincpro/criteria/meta/meta";
import type { Bucket, Page, Pivot } from "@sincpro/criteria/page/page";
import type { Source } from "@sincpro/criteria/source/source";

/** How to read a set of rows as a source. */
export interface FromRowsOptions {
  /**
   * What the rows are, as a model definition. Without one it is read off the rows themselves
   * — see {@link describeRows} — which is a guess, and a good enough one to filter and sort
   * by. Hand over the definition a server sent and the guess is not used at all.
   */
  meta?: Meta;

  /** Which field identifies a row, when the definition is being guessed. */
  identity?: string;

  /**
   * The clock of whoever asks: the zone a day begins on and a month is cut on, or everything a
   * dynamic value reads (`{ timeZone, now, context }`). UTC without one.
   */
  clock?: Clock;
}

/**
 * A source over rows already in hand.
 *
 * Not a test double. This is what a caller uses when it brought everything down and wants to
 * filter, sort, page, group and pivot it itself — with the same criteria it would have sent
 * to a server, so the day it stops bringing everything down, only the source changes. It
 * answers `read`, `group` and `pivot`, because everything it needs is right here.
 *
 * @example
 * const datasets = resource(fromRows(rows, { identity: "dataset_id" }));
 * const page = await datasets.page(criteria().selection(["encoding", "=", "utf-8"]).limit(20));
 *
 * @example
 * // «today» and «this month» are the ones of La Paz
 * const orders = resource(fromRows(rows, { clock: "America/La_Paz" }));
 */
export function fromRows<T = AnyRecord>(
  rows: readonly T[],
  options: FromRowsOptions = {},
): Source<T> & { meta: Meta } {
  const { clock, identity } = options;
  const meta = options.meta ?? describeRows(rows, { identity });
  return {
    meta,
    read: (criteria: Criteria<T>): Page<T> => answer(rows, criteria, meta, clock),
    group: (criteria: Criteria<T>): Page<Bucket<T>> =>
      answerGroups(rows, criteria, meta, clock),
    pivot: (criteria: Criteria<T>, axes: Axes<T>): Pivot =>
      answerPivot(rows, criteria, axes, meta, clock),
  };
}
