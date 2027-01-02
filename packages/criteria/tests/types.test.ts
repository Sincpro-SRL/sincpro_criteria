/**
 * The type-level contract. `@ts-expect-error` fails the build when the error it names stops
 * happening, so these are checked by `make typecheck` rather than at runtime.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  criteria,
  dynamic,
  type Filter,
  InvalidCriteria,
  type Measure,
  measure,
  merge,
  readFilter,
  selection,
} from "@sincpro/criteria";

import type { Dataset } from "./fixtures";

describe("typing is opt-in", () => {
  it("asks nothing of a caller that has no type yet", () => {
    const q = criteria().selection(["whatever", "=", 1], ["anything_else", ">", 2]);
    assert.ok(q.value.selection);
  });

  it("checks the field names when there is a record to check them against", () => {
    const q = criteria<Dataset>().selection(
      ["encoding", "=", "utf-8"],
      ["row_count", ">", 1000],
    );
    assert.ok(q.value.selection);
  });

  it("refuses a field the record does not have", () => {
    const q = criteria<Dataset>().selection(
      // @ts-expect-error 'encodig' is not a field of Dataset
      ["encodig", "=", "utf-8"],
    );
    assert.ok(q.value.selection);
  });

  it("admits a path through a field the record has, and any path when it has no type", () => {
    const named = criteria<Dataset>().groupBy("producer_id.country");
    assert.equal(named.value.grouping?.group_by?.[0]?.field, "producer_id.country");
    const open = criteria().groupBy("customer.country");
    assert.equal(open.value.grouping?.group_by?.[0]?.field, "customer.country");
    // @ts-expect-error 'customer' is not a field of Dataset, so neither is a path from it
    criteria<Dataset>().groupBy("customer.country");
    assert.throws(
      () => criteria().groupBy("customer."),
      (error: unknown) =>
        error instanceof InvalidCriteria &&
        error.message ===
          "'customer.' is not a path of fields; write it as `customer.country`",
    );
  });

  it("refuses an ordering, a level and a mask over fields the record does not have", () => {
    // @ts-expect-error 'gone' is not a field of Dataset
    criteria<Dataset>().groupBy("gone");
    // @ts-expect-error 'gone' is not a field of Dataset
    criteria<Dataset>().specification({ gone: {} });
    // @ts-expect-error 'gone' is not a field of Dataset
    criteria<Dataset>().measures({ rows: measure.sum("gone") });
    assert.ok(true);
  });

  it("keeps one filter readable when its conditions name different fields", () => {
    // The trap this guards: inferring the record from the first field name and rejecting
    // every other one against it.
    const filter = selection.all(["a", "=", 1], ["b", "like", "x"], ["c", ">", 2]);
    assert.ok(filter);
  });

  it("merges two plain criteria that name different fields", () => {
    const merged = merge(
      { selection: readFilter(["a", "=", 1]) },
      { selection: readFilter(["b", ">", 2]) },
    );
    assert.ok(merged.selection);
  });

  it("refuses an ordering by a field the record does not have", () => {
    // @ts-expect-error 'gone' is not a field of Dataset
    criteria<Dataset>().order("gone");
    // @ts-expect-error a descending ordering names a field too
    criteria<Dataset>().order("-gone");
    assert.ok(true);
  });

  it("refuses a having over a number this grouping does not fold", () => {
    criteria<Dataset>()
      .groupBy("encoding")
      .measures({ rows: measure.sum("row_count") })
      // @ts-expect-error 'pages' is not one of this grouping's measures
      .whereMeasures(["pages", ">", 10]);
    assert.ok(true);
  });

  it("offers the measures it declared, and count", () => {
    const q = criteria<Dataset>()
      .groupBy("encoding")
      .measures({ rows: measure.sum("row_count") })
      .whereMeasures(["rows", ">", 1000], ["count", ">", 10])
      .orderGroups("-rows");
    assert.ok(q.value.grouping?.where_measures);
  });

  it("lets a template over any record name the fields every one of them has", () => {
    interface HasState {
      state: string;
      made_on: string;
      customer: { country: string } | null;
    }
    const open = <T extends HasState>() => {
      // @ts-expect-error not every record a template takes has an 'amount'
      criteria<T>().order("amount");
      return criteria<T>()
        .selection(["state", "=", "open"], selection.any<T>(["made_on", "is null", true]))
        .groupBy("state", ["made_on", "month"], "customer.country")
        .measures({ states: measure.countDistinct("state") })
        .order("-made_on");
    };
    const { value } = open<HasState & { amount: number }>();
    assert.deepEqual(value.order, [{ field: "made_on", descending: true }]);
    assert.deepEqual(
      value.grouping?.group_by?.map(({ field }) => field),
      ["state", "made_on", "customer.country"],
    );
  });

  it("keeps the record's type through a merge done on the builder", () => {
    const merged = criteria<Dataset>()
      .selection(["encoding", "=", "utf-8"])
      .merge(criteria<Dataset>().limit(10));
    const back: typeof merged.value.order = merged.value.order;
    assert.equal(back, undefined);
  });
});

describe("a condition is checked by what its field holds", () => {
  enum Priority {
    low = "low",
    high = "high",
  }
  interface Ticket {
    ticket_id: number;
    title: string;
    state: "open" | "solved" | "closed";
    hours: number;
    /** A decimal travels as text. */
    cost: string;
    urgent: boolean;
    opened_on: string;
    solved_at: Date | null;
    owner?: string | null;
    priority: Priority;
    tags: string[];
    scores: readonly number[];
    answers: (number | null)[];
    customer: { id: string; name: string } | null;
    lines: { sku: string }[];
    extra: unknown;
  }
  /** Conditions over a ticket, as a component takes them. */
  const asked = (...conditions: Filter<Ticket>[]): number => conditions.length;

  it("takes what each field holds", () => {
    asked(
      ["ticket_id", "in", [1, 2]],
      ["title", "like", "printer"],
      ["state", "=", "open"],
      ["state", "in", ["open", "solved"]],
      ["hours", ">=", 2.5],
      ["hours", "between", [1, 8]],
      ["cost", ">", "10.50"],
      ["cost", ">", 10],
      ["urgent", "=", true],
      ["opened_on", "between", ["2026-01-01", "2026-02-01"]],
      ["solved_at", ">=", new Date()],
      ["solved_at", "<", "2026-02-01"],
      ["solved_at", "is null", true],
      ["owner", "=", null],
      ["owner", "not in", [null, "u-1"]],
      ["priority", "=", Priority.high],
      ["priority", "=", "high"],
      ["tags", "contains", "vip"],
      ["scores", "contains", 10],
      ["tags", "=", ["vip", "new"]],
      ["answers", "contains", 10],
      ["answers", "=", [1, null]],
    );
    assert.ok(true);
  });

  it("refuses a value its field never holds", () => {
    // @ts-expect-error 'opne' is not a state
    asked(["state", "=", "opne"]);
    // @ts-expect-error nor in a list
    asked(["state", "in", ["open", "sovled"]]);
    // @ts-expect-error nor inside a group
    asked({
      any: [
        ["state", "=", "opne"],
        ["urgent", "=", true],
      ],
    });
    // @ts-expect-error nor denied
    asked({ negate: ["state", "=", "opne"] });
    // @ts-expect-error 'hihg' is not a priority
    asked(["priority", "=", "hihg"]);
    // @ts-expect-error hours are a number
    asked(["hours", ">", "many"]);
    // @ts-expect-error a boolean is not a word
    asked(["urgent", "=", "yes"]);
    // @ts-expect-error a range has two ends
    asked(["hours", "between", [1]]);
    // @ts-expect-error a list is asked with 'in'
    asked(["state", "=", ["open", "solved"]]);
    // @ts-expect-error a score is a number
    asked(["scores", "contains", "ten"]);
    // @ts-expect-error and so is an answer, when there is one
    asked(["answers", "contains", "ten"]);
    // @ts-expect-error a value is there or it is not
    asked(["solved_at", "is null", "yes"]);
    // @ts-expect-error no condition is nothing
    asked(undefined);
    assert.ok(true);
  });

  it("refuses an operator its field does not take", () => {
    // @ts-expect-error 'like' is asked of a text
    asked(["hours", "like", 1]);
    // @ts-expect-error a boolean has no order
    asked(["urgent", ">", false]);
    // @ts-expect-error 'contains' is asked of a list
    asked(["title", "contains", "printer"]);
    // @ts-expect-error a list has no order
    asked(["tags", ">", "a"]);
    // @ts-expect-error nor has one with holes in it
    asked(["answers", ">", 1]);
    assert.ok(true);
  });

  it("compares a measure with what it worked out, which is not always a number", () => {
    const byState = criteria<Ticket>()
      .groupBy("state")
      .measures({
        all_urgent: measure.boolAnd("urgent"),
        last: measure.max("opened_on"),
        total: measure.sum("cost"),
      });
    byState.whereMeasures(["all_urgent", "=", true], ["last", ">=", "2026-01-01"]);
    byState.whereMeasures(["total", ">", "100.00"], ["total", ">", 100], ["count", ">", 3]);
    // @ts-expect-error nothing by that name was measured
    byState.whereMeasures(["totl", ">", 100]);
    // @ts-expect-error how many there are is a number
    byState.whereMeasures(["count", ">", "three"]);
    assert.ok(true);
  });

  it("takes a value that is read when the filter runs, in every field", () => {
    asked(
      ["opened_on", "<", dynamic.today()],
      ["opened_on", "between", dynamic.period("this_month")],
      ["solved_at", "between", [dynamic.today({ startOf: "month" }), dynamic.today()]],
      ["hours", ">", dynamic.field<Ticket>("ticket_id")],
      ["ticket_id", "in", dynamic.context("tickets")],
      ["owner", "=", dynamic.context("user_id")],
    );
    assert.ok(true);
  });

  it("checks nothing of what it does not know: a relation, and a field nobody typed", () => {
    asked(["customer", "=", "c-1"], ["lines", "is null", false], ["extra", "like", 1], {
      through: "lines",
      selection: ["sku", "=", "P-1"],
    });
    // @ts-expect-error that it is a field of the record is known
    asked(["custmer", "=", "c-1"]);
    assert.ok(true);
  });

  it("is a condition of any record as well, and the object that travels goes as it is", () => {
    const open: Filter<Ticket> = ["state", "=", "open"];
    const anybody: Filter = open;
    const stored: Filter<Ticket> = { field: "state", operator: "=", value: "open" };
    assert.deepEqual(readFilter(anybody), stored);
  });

  it("leaves the value to a template over any record, which does not know it yet", () => {
    const openOnes = <T extends { state: string; amount: number }>(): Filter<T> => ({
      all: [
        ["state", "=", "open"],
        ["amount", ">", 0],
      ],
    });
    const lost = <T extends { state: string }>(): Filter<T> =>
      // @ts-expect-error not every record a template takes has an 'amount'
      ["amount", ">", 0];
    const { all } = readFilter(openOnes<{ state: "open" | "paid"; amount: number }>()) as {
      all: unknown[];
    };
    assert.equal(all.length, 2);
    assert.ok(lost);
  });
});

describe("a measure says which field it works out", () => {
  interface Sale {
    product: string;
    amount: number;
  }
  type Row = { product: string; amount: number };
  /** Whose rows they are and what is worked out of them in ONE argument, as a component's props. */
  const drawn = <T extends object>(asked: {
    rows: readonly T[];
    measures: Readonly<Record<string, Measure<NoInfer<T>>>>;
  }) => Object.keys(asked.measures);
  const sales: Sale[] = [];
  const rows: Row[] = [];

  it("is checked against a record that is known after it was written", () => {
    drawn({ rows: sales, measures: { sold: measure.sum("amount") } });
    drawn({
      rows,
      measures: { sold: measure.sum("amount"), typical: measure.median("amount") },
    });
    // @ts-expect-error 'amuont' is not a field of Sale
    drawn({ rows: sales, measures: { sold: measure.sum("amuont") } });
    // @ts-expect-error nor of a record written as a type
    drawn({ rows, measures: { sold: measure.percentile("amuont", 0.9) } });
    assert.ok(true);
  });

  it("is checked when it was written apart", () => {
    const sold = measure.sum("amount");
    const lost = measure.sum("amuont");
    drawn({ rows: sales, measures: { sold } });
    drawn({ rows, measures: { sold } });
    // @ts-expect-error 'amuont' is not a field of Sale
    drawn({ rows: sales, measures: { lost } });
    // @ts-expect-error nor of a record written as a type
    drawn({ rows, measures: { lost } });
    assert.equal(sold.field, "amount");
  });

  it("is told its record by hand as before", () => {
    const sold: Measure<Sale> = measure.sum<Sale>("amount");
    // @ts-expect-error 'amuont' is not a field of Sale
    measure.sum<Sale>("amuont");
    const field: keyof Sale = "amount";
    const any: Measure<Sale> = measure.sum(field);
    assert.deepEqual(any, sold);
  });
});

describe("a value that is read when the filter runs is typed too", () => {
  it("accepts the names the engine declares", () => {
    const q = criteria<Dataset>().selection(
      ["registered_at", "<", dynamic.today()],
      ["registered_at", ">=", dynamic.today({ minus: { days: 30 }, startOf: "month" })],
      ["registered_at", "between", dynamic.period("this_month")],
      [
        "registered_at",
        "between",
        dynamic.period({ unit: "week", last: 2, includeCurrent: true }),
      ],
    );
    assert.ok(q.value.selection);
  });

  it("refuses a period that is not one the engine has", () => {
    assert.throws(() => {
      // @ts-expect-error 'this_mont' is not a PeriodName
      dynamic.period("this_mont");
    }, "and at run time it is refused as well");
  });

  it("refuses a unit that is not one a span counts in", () => {
    // @ts-expect-error 'day' is not a Unit: a span counts in days
    dynamic.today({ minus: { day: 3 } });
    assert.ok(true);
  });

  it("refuses a snap to a unit that is not a granularity", () => {
    // @ts-expect-error 'fortnight' is not a Grain
    dynamic.today({ startOf: "fortnight" });
    assert.ok(true);
  });

  it("refuses a window with both a last and a next", () => {
    // @ts-expect-error a window counts back or forward, not both
    dynamic.period({ unit: "day", last: 3, next: 3 });
    assert.ok(true);
  });

  it("checks the field a column is compared with, when there is a record to check it against", () => {
    dynamic.field<Dataset>("row_count");
    // @ts-expect-error 'gone' is not a field of Dataset
    dynamic.field<Dataset>("gone");
    assert.ok(true);
  });
});
