/**
 * What a criteria answers over a model, given by this engine.
 *
 * `criteria-answers.json`, right beside this file, is written by the Python framework's own suite
 * (`tests/ddd/criteria/test_criteria_answers.py`, `make criteria-contract`): a model as its
 * contract publishes it, its records as they travel, and each question with what a server answers
 * — the pages and their cursors, what is dropped and why, the groups with their measures — or
 * the words it refuses it with. The database answers the same file, so rows in hand and a server
 * give one answer.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { AnyRecord, Bucket, Criteria, Dropped, FieldMeta } from "@sincpro/criteria";
import { InvalidCriteria, metaFromContract, readCriteria } from "@sincpro/criteria";
import type { ResolutionContext } from "@sincpro/criteria/engine";
import { answer, answerGroups } from "@sincpro/criteria/engine";

interface Asked {
  name: string;
  timezone?: string;
  since?: string;
  [part: string]: unknown;
}

interface Answer {
  invoices: AnyRecord[];
  cursor: string | null;
  count: { value: number; exact: boolean } | null;
  dropped: Dropped[];
  groups?: AnyRecord[];
  groups_count?: number;
}

const written = JSON.parse(
  readFileSync(new URL("./criteria-answers.json", import.meta.url), "utf8"),
) as {
  contract: Parameters<typeof metaFromContract>[0];
  records: AnyRecord[];
  questions: (Asked & { answers: Answer[] })[];
  refused: (Asked & { message: string })[];
};
const meta = metaFromContract(written.contract);

const PARTS = ["selection", "order", "pagination", "count", "specification", "grouping"];

/** The criteria of a question: one that names nothing to bring asks a reference to each record. */
function criteriaOf(asked: Asked): Criteria {
  const said = Object.entries(asked).filter(([part]) => PARTS.includes(part));
  return readCriteria({ specification: {}, ...Object.fromEntries(said) });
}

function resolutionOf({ timezone, since }: Asked): ResolutionContext {
  return { timeZone: timezone ?? "UTC", context: { since } };
}

/** What a group measured, a number by its amount to six places: an average has as many as its
 *  engine gives it. */
function amountOf(measured: unknown): unknown {
  const amount = typeof measured === "string" ? Number(measured) : measured;
  return typeof amount === "number" && !Number.isNaN(amount) ? amount.toFixed(6) : measured;
}

/** A group as the file holds it: without the criteria that opens it, which each engine writes its
 *  own way and is held to by the records it brings. */
function asWritten(group: Bucket | AnyRecord): AnyRecord {
  const { groups = [], measures = {} } = group as Bucket;
  const amounts = Object.entries(measures).map(([name, one]) => [name, amountOf(one)]);
  const told: AnyRecord = {
    display: null,
    openable: true,
    ...group,
    measures: Object.fromEntries(amounts),
    groups: groups.map(asWritten),
  };
  delete told.criteria;
  return told;
}

function everyGroup(groups: readonly Bucket[]): Bucket[] {
  return groups.flatMap((one) => [one, ...everyGroup(one.groups ?? [])]);
}

describe("a question answered as the server answers it", () => {
  for (const asked of written.questions) {
    it(asked.name, () => {
      const resolution = resolutionOf(asked);
      let criteria = criteriaOf(asked);
      for (const expected of asked.answers) {
        const page = answer(written.records, criteria, meta, resolution);
        assert.deepEqual(page.rows, expected.invoices);
        assert.deepEqual(page.count, expected.count);
        assert.deepEqual(page.dropped, expected.dropped);
        assert.equal(page.cursor, expected.cursor);

        if (expected.groups !== undefined) {
          const groups = answerGroups(written.records, criteria, meta, resolution);
          assert.deepEqual(groups.rows.map(asWritten), expected.groups.map(asWritten));
          assert.deepEqual(groups.count, expected.count);
          assert.equal(groups.groupsCount, expected.groups_count);
        }
        const pagination = { ...criteria.pagination, strategy: { token: page.cursor } };
        criteria = { ...criteria, pagination };
      }
    });
  }
});

describe("a group opens on the records it counts", () => {
  for (const asked of written.questions.filter((one) => one.grouping !== undefined)) {
    it(asked.name, () => {
      const resolution = resolutionOf(asked);
      const { rows } = answerGroups(written.records, criteriaOf(asked), meta, resolution);
      for (const group of everyGroup(rows)) {
        if (group.openable === false) continue;
        const opened = answer(written.records, group.criteria, meta, resolution);
        assert.equal(opened.count?.value, group.count, `the group of ${String(group.value)}`);
      }
    });
  }
});

describe("a question with no answer is refused with the server's words", () => {
  for (const asked of written.refused) {
    it(asked.name, () => {
      const read = asked.grouping === undefined ? answer : answerGroups;
      assert.throws(
        () => read(written.records, criteriaOf(asked), meta, resolutionOf(asked)),
        (error: unknown) =>
          error instanceof InvalidCriteria && error.message === asked.message,
      );
    });
  }
});

/** The identities a filter brings, and what the answer says it left out. */
function brought(selection: unknown, model = meta): { ids: unknown[]; dropped: Dropped[] } {
  const { rows, dropped } = answer(written.records, readCriteria({ selection }), model);
  return { ids: rows.map((one) => (one as AnyRecord)["id"]), dropped };
}

describe("a day is written as its two instants after the question is read", () => {
  it("a field that only answers `=` is asked for a day", () => {
    const issued: FieldMeta = { ...meta.fields["issued_at"]!, ops: ["="] };
    const model = { ...meta, fields: { ...meta.fields, issued_at: issued } };
    const asked = { field: "issued_at", operator: "=", value: "2026-01-10" };
    assert.deepEqual(brought(asked, model), { ids: ["i001", "i006"], dropped: [] });
  });

  it("a range with a bound that is no day is left out whole", () => {
    const asked = { field: "issued_at", operator: "between", value: ["2026-01-10", "soon"] };
    const { ids, dropped } = brought(asked);
    assert.equal(ids.length, written.records.length);
    assert.deepEqual(dropped, [{ field: "issued_at", reason: "bad_value" }]);
  });
});

it("a text that only starts with a date is refused, as the server refuses it", () => {
  const records = [...written.records, { id: "i008", received: "2026-01-31T10:00 or so" }];
  const grouping = { group_by: [{ field: "received", grain: "month" }] };
  assert.throws(
    () => answerGroups(records, readCriteria({ grouping }), meta),
    new InvalidCriteria(
      "'2026-01-31T10:00 or so' is not a date: it cannot be cut to a unit of time",
    ),
  );
});
