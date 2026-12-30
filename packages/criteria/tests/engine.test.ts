import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import {
  type AnyRecord,
  type Criteria,
  criteria,
  dynamic,
  encodeBase64Url,
  type Expression,
  type FieldMeta,
  GROUP_COUNT,
  InvalidCriteria,
  matching,
  measure,
  type Meta,
  ProgrammingError,
} from "@sincpro/criteria";
import {
  answer,
  answerGroups,
  cellOf,
  cutTo,
  groupsOf,
  mintCursor,
  orderingFor,
  partOf,
  pivotOf,
  rangeNamed,
  rangeOf,
  readCursor,
  sortRows,
} from "@sincpro/criteria/engine";

import type { Dataset } from "./fixtures";
import { datasetMeta } from "./fixtures";

const rows: Dataset[] = [
  {
    dataset_id: "d1",
    name: "labs.csv",
    encoding: "utf-8",
    row_count: 300,
    registered_at: "2026-01-10T00:00:00.000Z",
    producer_id: "p1",
    tags: ["raw"],
  },
  {
    dataset_id: "d2",
    name: "sales.csv",
    encoding: "utf-8",
    row_count: 1200,
    registered_at: "2026-01-20T00:00:00.000Z",
    producer_id: null,
    tags: ["raw", "clean"],
  },
  {
    dataset_id: "d3",
    name: "stock.csv",
    encoding: "latin-1",
    row_count: 50,
    registered_at: "2026-02-03T00:00:00.000Z",
    producer_id: "p1",
    tags: [],
  },
  {
    dataset_id: "d4",
    name: "trips.csv",
    encoding: "utf-8",
    row_count: 9000,
    registered_at: "2026-02-28T00:00:00.000Z",
    producer_id: "p2",
    tags: ["clean"],
  },
  {
    dataset_id: "d5",
    name: "users.csv",
    encoding: "latin-1",
    row_count: 700,
    registered_at: "2026-03-05T00:00:00.000Z",
    producer_id: "p2",
    tags: ["raw"],
  },
];

const ids = (page: { rows: Dataset[] }) => page.rows.map((one) => one.dataset_id);

describe("ordering", () => {
  it("appends the identity as a tiebreaker, or a keyset page repeats or skips rows", () => {
    assert.deepEqual(orderingFor(criteria<Dataset>().order("encoding").value, datasetMeta), [
      { field: "encoding" },
      { field: "dataset_id", descending: undefined },
    ]);
  });

  it("does not append it twice", () => {
    assert.deepEqual(
      orderingFor(criteria<Dataset>().order("-dataset_id").value, datasetMeta),
      [{ field: "dataset_id", descending: true }],
    );
  });

  it("falls back to the model's default order", () => {
    assert.deepEqual(orderingFor({}, datasetMeta), [
      { field: "dataset_id", descending: true },
    ]);
  });

  it("sorts by an earlier key first, and keeps the order of equals", () => {
    const sorted = sortRows(rows, [
      { field: "encoding" },
      { field: "row_count", descending: true },
    ]);
    assert.deepEqual(
      sorted.map((one) => one.dataset_id),
      ["d5", "d3", "d4", "d2", "d1"],
    );
  });
});

describe("a page out of rows in hand", () => {
  it("filters, sorts, pages and counts", () => {
    const page = answer(
      rows,
      criteria<Dataset>().selection(["encoding", "=", "utf-8"]).order("row_count").limit(2),
      datasetMeta,
    );
    assert.deepEqual(ids(page), ["d1", "d2"]);
    assert.deepEqual(page.count, { value: 3, exact: true });
    assert.ok(page.cursor);
  });

  it("resumes exactly where the previous page ended", () => {
    const first = criteria<Dataset>().order("row_count").limit(2);
    const one = answer(rows, first, datasetMeta);
    const two = answer(rows, first.cursor(one.cursor), datasetMeta);
    const three = answer(rows, first.cursor(two.cursor), datasetMeta);
    assert.deepEqual(ids(one), ["d3", "d1"]);
    assert.deepEqual(ids(two), ["d5", "d2"]);
    assert.deepEqual(ids(three), ["d4"]);
    assert.equal(three.cursor, null, "the last page names no next one");
  });

  it("walks every row exactly once, however the page falls", () => {
    for (const limit of [1, 2, 3, 5, 9]) {
      const base = criteria<Dataset>().order("-registered_at").limit(limit);
      const walked: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 20; guard += 1) {
        const page: ReturnType<typeof answer<Dataset>> = answer(
          rows,
          cursor === null ? base : base.cursor(cursor),
          datasetMeta,
        );
        walked.push(...ids(page));
        cursor = page.cursor;
        if (cursor === null) break;
      }
      assert.deepEqual(walked.sort(), ["d1", "d2", "d3", "d4", "d5"], `limit ${limit}`);
    }
  });

  it("places NULL first ascending and last descending, and walks past it like a value", () => {
    const everything = (order: "producer_id" | "-producer_id") =>
      ids(answer(rows, criteria<Dataset>().order(order).limit(10), datasetMeta));
    assert.deepEqual(everything("producer_id"), ["d2", "d1", "d3", "d4", "d5"]);
    assert.deepEqual(everything("-producer_id"), ["d5", "d4", "d3", "d1", "d2"]);

    for (const order of ["producer_id", "-producer_id"] as const) {
      for (const limit of [1, 2, 3, 4]) {
        const base = criteria<Dataset>().order(order).limit(limit);
        const walked: string[] = [];
        let cursor: string | null = null;
        for (let guard = 0; guard < 20; guard += 1) {
          const page: ReturnType<typeof answer<Dataset>> = answer(
            rows,
            cursor === null ? base : base.cursor(cursor),
            datasetMeta,
          );
          walked.push(...ids(page));
          cursor = page.cursor;
          if (cursor === null) break;
        }
        assert.deepEqual(walked, everything(order), `${order}, limit ${limit}`);
      }
    }
  });

  it("counts rows instead, when a grid jumps to a page", () => {
    const page = answer(
      rows,
      criteria<Dataset>().order("dataset_id").limit(2).offset(2),
      datasetMeta,
    );
    assert.deepEqual(ids(page), ["d3", "d4"]);
    assert.equal(
      page.cursor,
      null,
      "counting rows needs no token: the caller knows its count",
    );
  });

  it("says nothing about the count when nobody asked for one", () => {
    assert.equal(answer(rows, criteria<Dataset>().counting("none"), datasetMeta).count, null);
  });

  it("carries the definition it answered over", () => {
    assert.equal(answer(rows, criteria<Dataset>(), datasetMeta).meta, datasetMeta);
  });

  it("drops what the model cannot answer and still runs", () => {
    const page = answer(
      rows,
      criteria<Dataset>().selection(["gone" as never, "=", 1]),
      datasetMeta,
    );
    assert.deepEqual(page.dropped, [{ field: "gone", reason: "unknown_field" }]);
    assert.equal(page.rows.length, 5);
  });

  it("refuses a page ordered by a list, which has no order to page by", () => {
    assert.throws(
      () => answer(rows, criteria<Dataset>().order("tags"), datasetMeta),
      InvalidCriteria,
    );
  });
});

describe("what each record brings", () => {
  const named = { ...datasetMeta, display: "name" };

  it("brings the record whole when the reading asks for nothing", () => {
    const page = answer(rows, criteria<Dataset>().limit(1), named);
    assert.deepEqual(Object.keys(page.rows[0]!), Object.keys(rows[0]!));
  });

  it("brings a reference — the identity and the display — for `matching`'s empty mask", () => {
    const page = answer(
      rows,
      { ...matching(named, ""), order: [{ field: "dataset_id" }] },
      named,
    );
    assert.deepEqual(page.rows.slice(0, 2), [
      { dataset_id: "d1", name: "labs.csv" },
      { dataset_id: "d2", name: "sales.csv" },
    ]);
  });

  it("brings the identity and what the specification names, a missing one as null", () => {
    const page = answer(
      rows,
      criteria<Dataset>()
        .specification({ encoding: {}, producer_id: {} })
        .order("dataset_id"),
      named,
    );
    assert.deepEqual(page.rows[1], {
      dataset_id: "d2",
      encoding: "utf-8",
      producer_id: null,
    });
  });

  it("pages over the whole rows: a masked page resumes where the whole one would", () => {
    const whole = criteria<Dataset>().order("row_count").limit(2);
    const reference = whole.specification({});
    const one = answer(rows, reference, named);
    const two = answer(rows, reference.cursor(one.cursor), named);
    assert.deepEqual(ids(two), ids(answer(rows, whole.cursor(one.cursor), named)));
  });

  it("masks an embedded value by its own definition, and leaves the rest of it out", () => {
    const size: Meta = {
      aggregate: "Size",
      identity: "",
      default_order: "",
      fields: {
        width: datasetMeta.fields["row_count"]!,
        height: datasetMeta.fields["row_count"]!,
      },
    };
    const sized: Meta = {
      ...named,
      fields: { ...named.fields, size: { ...datasetMeta.fields["name"]!, definition: size } },
    };
    const page = answer(
      [{ ...rows[0]!, size: { width: 3, height: 4 } }],
      { specification: { size: { specification: { width: {} } } } },
      sized,
    );
    assert.deepEqual(page.rows, [{ dataset_id: "d1", size: { width: 3 } }]);
  });
});

describe("a text that writes a date", () => {
  const twice = ["2026-01-10T00:00:00Z", "2026-01-09T20:00:00-04:00"];
  const named = twice.map((name, at) => ({ ...rows[0]!, dataset_id: `n${at}`, name }));

  it("is the text it is, whatever instant it writes", () => {
    const [first] = twice;
    const asked = criteria<Dataset>().selection(["name", "=", first!]);
    assert.deepEqual(ids(answer(named, asked, datasetMeta)), ["n0"]);
    assert.deepEqual(ids(answer(named, criteria<Dataset>().order("name"), datasetMeta)), [
      "n1",
      "n0",
    ]);
  });

  it("is a group of its own, and one more of the different ones", () => {
    const { rows: groups } = answerGroups(
      named,
      criteria<Dataset>().groupBy("name"),
      datasetMeta,
    );
    assert.deepEqual(
      groups.map((one) => [one.value, one.count]),
      [
        [twice[1], 1],
        [twice[0], 1],
      ],
    );
    const [all] = answerGroups(
      named,
      criteria<Dataset>()
        .groupBy("encoding")
        .measures({ names: { function: "count_distinct", field: "name" } }),
      datasetMeta,
    ).rows;
    assert.equal(all!.measures?.names, 2);
  });

  it("is a member of a list as it is written", () => {
    const tagged = [{ ...rows[0]!, tags: [twice[0]!] }];
    const holding = (value: string) =>
      answer(tagged, criteria<Dataset>().selection(["tags", "contains", value]), datasetMeta);
    assert.equal(holding(twice[0]!).rows.length, 1);
    assert.equal(holding(twice[1]!).rows.length, 0);
  });
});

describe("a relation the specification names", () => {
  const product: Meta = {
    aggregate: "Product",
    identity: "id",
    default_order: "-id",
    display: "name",
    fields: { id: datasetMeta.fields["name"]!, name: datasetMeta.fields["name"]! },
  };
  const line: Meta = {
    aggregate: "Line",
    identity: "id",
    default_order: "-id",
    fields: {
      id: datasetMeta.fields["name"]!,
      quantity: datasetMeta.fields["row_count"]!,
      product: { ...datasetMeta.fields["name"]!, type: "many2one", definition: product },
    },
  };
  const order: Meta = {
    aggregate: "Order",
    identity: "id",
    default_order: "-id",
    fields: {
      id: datasetMeta.fields["name"]!,
      lines: {
        ...datasetMeta.fields["name"]!,
        type: "one2many",
        many: true,
        definition: line,
      },
    },
  };
  const lines = [
    { id: "l1", quantity: 1, product: { id: "p1", name: "Desk", price: "50.00" } },
    { id: "l2", quantity: 3, product: { id: "p2", name: "Lamp", price: "5.00" } },
    { id: "l3", quantity: 2, product: null },
  ];
  const page = { items: lines, count: { value: 3, exact: true }, cursor: null };
  type Held = Omit<typeof page, "cursor"> & { cursor: string | null };
  const linesOf = (held: unknown, node: Criteria): unknown =>
    answer([{ id: "o1", lines: held }], { specification: { lines: node } }, order).rows[0]!
      .lines;

  it("comes as the page it travels as, each record cut to what its node brings", () => {
    assert.deepEqual(linesOf(page, { specification: { quantity: {} } }), {
      items: [
        { id: "l3", quantity: 2 },
        { id: "l2", quantity: 3 },
        { id: "l1", quantity: 1 },
      ],
      count: { value: 3, exact: true },
      cursor: null,
    });
  });

  it("is filtered, ordered and paged by its node, and says where it goes on", () => {
    const largest: Criteria = {
      selection: { field: "quantity", operator: ">", value: 1 },
      order: [{ field: "quantity", descending: true }],
      pagination: { limit: 1 },
      specification: { quantity: {} },
    };
    const answered = linesOf(page, largest) as Held;
    assert.deepEqual(answered.items, [{ id: "l2", quantity: 3 }]);
    assert.deepEqual(answered.count, { value: 2, exact: true });

    const next = {
      ...largest,
      pagination: { limit: 1, strategy: { token: answered.cursor } },
    };
    assert.deepEqual(answer(lines, next, line).rows, [{ id: "l3", quantity: 2 }]);
  });

  it("brings forty records when its node asks for no page, and tells how many there are", () => {
    const many = Array.from({ length: 45 }, (_, at) => ({ id: `l${at}`, quantity: at }));
    const held = { items: many, count: { value: 45, exact: true }, cursor: null };
    const answered = linesOf(held, {}) as Held;
    assert.equal(answered.items.length, 40);
    assert.deepEqual(answered.count, { value: 45, exact: true });
    assert.notEqual(answered.cursor, null);
    assert.equal((linesOf(many, {}) as unknown[]).length, 45, "a list is whole");
  });

  it("is cut in turn: the relation of a relation, by the node inside its node", () => {
    const named: Criteria = {
      order: [{ field: "id" }],
      specification: { product: { specification: {} } },
    };
    assert.deepEqual(linesOf(lines, named), [
      { id: "l1", product: { id: "p1", name: "Desk" } },
      { id: "l2", product: { id: "p2", name: "Lamp" } },
      { id: "l3", product: null },
    ]);
  });

  it("is nothing when it is one record and the filter of its node leaves it out", () => {
    const lamps: Criteria = { selection: { field: "name", operator: "=", value: "Lamp" } };
    const named = { order: [{ field: "id" }], specification: { product: lamps } };
    const answered = linesOf(lines, named) as { product: { id: string } | null }[];
    assert.deepEqual(
      answered.map(({ product: held }) => held?.id ?? null),
      [null, "p2", null],
    );
  });

  it("is one record when the model says so, though it has a field called items", () => {
    const basket: Meta = { ...product, aggregate: "Basket", display: "items" };
    basket.fields = { ...product.fields, items: datasetMeta.fields["tags"]! };
    const bought: Meta = { ...order, fields: { ...order.fields } };
    const type = "many2one" as const;
    bought.fields.basket = { ...line.fields["product"]!, type, definition: basket };
    const held = { id: "o1", basket: { id: "b1", items: ["desk", "lamp"] } };

    const asked: Criteria = { specification: { basket: { specification: { items: {} } } } };
    assert.deepEqual(answer([held], asked, bought).rows, [held]);
    const crossed = {
      through: "basket",
      selection: { field: "id", operator: "=", value: "b1" },
    };
    bought.fields.basket.navigable = true;
    assert.equal(answer([held], { selection: crossed } as Criteria, bought).rows.length, 1);
  });

  it("keeps the count of the last page of a walk: what came before it is not in hand", () => {
    const last = { items: lines.slice(2), count: { value: 90, exact: true }, cursor: null };
    assert.deepEqual(linesOf(last, { specification: { quantity: {} } }), {
      items: [{ id: "l3", quantity: 2 }],
      count: { value: 90, exact: true },
      cursor: null,
    });
  });

  it("reads one «today» for the record and its relations, though the day turns meanwhile", () => {
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-01T23:59:59.999Z") });
    const placed: Meta = structuredClone(order);
    const day: FieldMeta = { ...datasetMeta.fields["registered_at"]!, type: "date" };
    placed.fields.placed_on = day;
    placed.fields.lines!.definition!.fields.placed_on = day;
    const atMidnight = {
      id: "o1",
      placed_on: "2026-12-01",
      get lines() {
        mock.timers.setTime(new Date("2026-12-02T00:00:00Z").getTime());
        return [{ id: "l1", placed_on: "2026-12-01" }];
      },
    };
    const today: Expression = { field: "placed_on", operator: "=", value: dynamic.today() };

    const asked: Criteria = {
      selection: today,
      specification: { lines: { selection: today, specification: {} } },
    };
    const [record] = answer<AnyRecord>([atMidnight], asked, placed).rows;
    mock.timers.reset();
    assert.deepEqual(record?.lines, [{ id: "l1" }]);
  });

  it("keeps the count and the cursor of a page that goes on: the rest is not in hand", () => {
    const first = {
      items: lines.slice(0, 2),
      count: { value: 90, exact: true },
      cursor: "x",
    };
    const node: Criteria = {
      selection: { field: "quantity", operator: ">", value: 1 },
      specification: { quantity: {} },
    };
    assert.deepEqual(linesOf(first, node), {
      items: [
        { id: "l1", quantity: 1 },
        { id: "l2", quantity: 3 },
      ],
      count: { value: 90, exact: true },
      cursor: "x",
    });
  });
});

describe("the cursor", () => {
  it("is refused under an ordering it was not minted for", () => {
    const token = mintCursor(rows[0]!, [{ field: "row_count" }]);
    assert.deepEqual(readCursor(token, "row_count").keys, [300]);
    assert.throws(() => readCursor(token, "-row_count"), InvalidCriteria);
  });

  it("brings a date back as a date, not as text that compares as text", () => {
    const at = new Date("2026-03-14T15:09:26.000Z");
    const token = mintCursor({ made_at: at }, [{ field: "made_at" }]);
    const [key] = readCursor(token, "made_at").keys;
    assert.ok(key instanceof Date);
    assert.equal((key as Date).toISOString(), at.toISOString());
  });

  it("goes on from a date that says no zone, on a machine of any", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/New_York";
    const unzoned = ["00", "01", "02"].map((hour) => ({
      ...rows[0]!,
      dataset_id: hour,
      registered_at: `2026-01-10T${hour}:00:00`,
    }));
    for (const [order, expected] of [
      ["registered_at", "01"],
      ["-registered_at", "01"],
    ] as const) {
      const asked = criteria<Dataset>().order(order).limit(1);
      const { cursor } = answer(unzoned, asked, datasetMeta);
      assert.deepEqual(ids(answer(unzoned, asked.cursor(cursor!), datasetMeta)), [expected]);
    }
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("is refused when the date it carries is none", () => {
    const token = encodeBase64Url(JSON.stringify({ k: [{ __dt__: "soon" }], o: "at" }));
    assert.throws(() => readCursor(token, "at"), InvalidCriteria);
  });

  it("is refused when it is not a token at all", () => {
    assert.throws(() => readCursor("not-a-token", "id"), InvalidCriteria);
  });
});

describe("grouping", () => {
  it("tells two pairs of texts apart, whatever the texts hold", () => {
    const pairs = [
      { ...rows[0]!, name: "a\u0000string:b", encoding: "c" },
      { ...rows[0]!, name: "a", encoding: "b\u0000string:c" },
    ];
    const pivot = pivotOf(
      pairs,
      { rows: ["name", "encoding"], columns: [] },
      undefined,
      datasetMeta,
    );
    assert.deepEqual(
      pivot.cells.map((cell) => cell.count),
      [1, 1],
    );
  });

  it("counts and folds every bucket, and carries the criteria that opens it", () => {
    const page = answerGroups(
      rows,
      criteria<Dataset>()
        .groupBy("encoding")
        .measures({ total: measure.sum("row_count") }),
      datasetMeta,
    );
    assert.deepEqual(
      page.rows.map((one) => [one.value, one.count, one.measures?.total]),
      [
        ["utf-8", 3, 10500],
        ["latin-1", 2, 750],
      ],
    );

    // Opening a bucket is a plain read with the criteria it came with.
    const opened = answer(rows, page.rows[1]!.criteria, datasetMeta);
    assert.deepEqual(ids(opened), ["d5", "d3"]);
  });

  it("splits a date by the grain, and opens the bucket with a range", () => {
    const page = answerGroups(
      rows,
      criteria<Dataset>().groupBy(["registered_at", "month"]),
      datasetMeta,
    );
    assert.deepEqual(
      page.rows.map((one) => [one.value, one.count]),
      [
        ["2026-01", 2],
        ["2026-02", 2],
        ["2026-03", 1],
      ],
    );

    // A label is not a value: `registered_at = "2026-01"` would match nothing.
    const opened = answer(rows, page.rows[0]!.criteria, datasetMeta);
    assert.deepEqual(ids(opened).sort(), ["d1", "d2"]);
  });

  it("answers the level below only for the rows of its bucket", () => {
    const page = answerGroups(
      rows,
      criteria<Dataset>()
        .groupBy("encoding")
        .groupBy("producer_id" as never),
      datasetMeta,
    );
    const utf8 = page.rows.find((one) => one.value === "utf-8")!;
    assert.deepEqual(
      utf8.groups?.map((one) => [one.value, one.count]),
      [
        ["p1", 1],
        ["p2", 1],
        [null, 1],
      ],
      "the empty ones come last",
    );
  });

  it("filters the groups the rows made, not the rows that made them", () => {
    const page = answerGroups(
      rows,
      criteria<Dataset>()
        .groupBy("encoding")
        .measures({ total: measure.sum("row_count") })
        .whereMeasures(["total", ">", 1000]),
      datasetMeta,
    );
    assert.deepEqual(
      page.rows.map((one) => one.value),
      ["utf-8"],
    );
  });

  it("orders the buckets by a fold, and pages them", () => {
    const page = answerGroups(
      rows,
      criteria<Dataset>()
        .groupBy("encoding")
        .measures({ total: measure.sum("row_count") })
        .orderGroups("-total")
        .limitGroups(1),
      datasetMeta,
    );
    assert.deepEqual(
      page.rows.map((one) => one.value),
      ["utf-8"],
    );
  });

  it("answers a page of ids per bucket when the criteria asked for a page", () => {
    const page = answerGroups(
      rows,
      criteria<Dataset>().groupBy("encoding").order("row_count").limit(1),
      datasetMeta,
    );
    const utf8 = page.rows.find((one) => one.value === "utf-8")!;
    assert.deepEqual(utf8.ids, ["d1"]);
    assert.ok(utf8.cursor, "and where the next page inside the bucket starts");
  });

  it("answers no ids when no page was asked for", () => {
    const page = answerGroups(rows, criteria<Dataset>().groupBy("encoding"), datasetMeta);
    assert.deepEqual(page.rows[0]!.ids, []);
    assert.equal(page.rows[0]!.cursor, null);
  });
});

describe("grouping, as sincpro_framework answers it", () => {
  const byProducer = criteria<Dataset>().groupBy("encoding", "producer_id");

  it("pages the first level only; the levels below come whole for its groups", () => {
    const page = answerGroups(rows, byProducer.limitGroups(1), datasetMeta);
    assert.deepEqual(
      page.rows.map((one) => one.value),
      ["utf-8"],
      "the first the model declares",
    );
    assert.deepEqual(
      page.rows[0]!.groups?.map((one) => one.value),
      ["p1", "p2", null],
      "a page of one group is not a page of one producer",
    );
  });

  it("gives ids and a cursor to the deepest level only", () => {
    const page = answerGroups(rows, byProducer.order("dataset_id").limit(1), datasetMeta);
    const utf8 = page.rows.find((one) => one.value === "utf-8")!;
    assert.deepEqual(utf8.ids, [], "a group above another shows its groups, not rows");
    assert.equal(utf8.cursor, null);

    const p1 = utf8.groups!.find((one) => one.value === "p1")!;
    assert.deepEqual(p1.ids, ["d1"]);
    assert.equal(p1.cursor, null, "its only row is on the page");
  });

  it("breaks a tie by the groups' own value, whatever order the rows came in", () => {
    // Reversed, the rows meet p2 before p1: a tie on count must not keep that order.
    const page = answerGroups(
      [...rows].reverse(),
      criteria<Dataset>().groupBy("producer_id").orderGroups("-count"),
      datasetMeta,
    );
    assert.deepEqual(
      page.rows.map((one) => [one.value, one.count]),
      [
        ["p1", 2],
        ["p2", 2],
        [null, 1],
      ],
    );
  });

  it("orders by a level's field that level only, and leaves the others by value", () => {
    const page = answerGroups(rows, byProducer.orderGroups("-producer_id"), datasetMeta);
    assert.deepEqual(
      page.rows.map((one) => one.value),
      ["utf-8", "latin-1"],
      "the encodings are not ordered by the producer",
    );
    assert.deepEqual(
      page.rows[0]!.groups?.map((one) => one.value),
      [null, "p2", "p1"],
      "the producers, descending — the empty one was last ascending",
    );
  });

  it("says how many groups the first level makes, whatever the page holds", () => {
    const every = answerGroups(rows, criteria<Dataset>().groupBy("producer_id"), datasetMeta);
    assert.equal(every.groupsCount, 3);

    const kept = criteria<Dataset>().groupBy("producer_id").whereMeasures(["count", ">", 1]);
    assert.equal(answerGroups(rows, kept.limitGroups(1), datasetMeta).groupsCount, 2);

    const past = answerGroups(rows, kept.limitGroups(1).offsetGroups(5), datasetMeta);
    assert.deepEqual(past.rows, []);
    assert.equal(past.groupsCount, 2, "past the end, still every group there is");
  });

  it("orders groups by their count under the name the public entry exports", () => {
    // `GROUP_COUNT` from the package's own door: a caller that orders or filters by the count
    // writes the name once, never «count» again by hand.
    const page = answerGroups(
      rows,
      criteria<Dataset>().groupBy("producer_id").orderGroups(`-${GROUP_COUNT}`),
      datasetMeta,
    );
    const counts = page.rows.map((one) => one.count);
    assert.deepEqual(
      counts,
      [...counts].sort((a, b) => b - a),
    );
  });

  it("refuses a name no group answers, as the framework does", () => {
    assert.throws(
      () =>
        answerGroups(
          rows,
          criteria<Dataset>().groupBy("encoding").orderGroups("name"),
          datasetMeta,
        ),
      /a grouping is ordered by a level, by a total or by count; 'name' is none of those/,
    );
    assert.throws(
      () =>
        answerGroups(
          rows,
          criteria<Dataset>()
            .groupBy("encoding")
            .whereMeasures(["size" as never, ">", 1]),
          datasetMeta,
        ),
      /'size' is not something a group folded/,
    );
    assert.throws(
      () =>
        answerGroups<Dataset>(
          rows,
          {
            grouping: {
              group_by: [{ field: "encoding" }],
              measures: { count: measure.sum<Dataset>("row_count") },
            },
          },
          datasetMeta,
        ),
      /'count' is how many rows a group holds; name the measure otherwise/,
    );
  });
});

describe("the grain", () => {
  it("cuts a date down to the label the engine writes", () => {
    const at = "2026-03-14T15:09:26.000Z";
    assert.equal(cutTo(at, "year"), "2026");
    assert.equal(cutTo(at, "month"), "2026-03");
    assert.equal(cutTo(at, "day"), "2026-03-14");
    assert.equal(cutTo(at, "week"), "2026-W11");
    assert.equal(cutTo(at, "quarter"), "2026-Q1");
    assert.equal(cutTo("2026-11-02T00:00:00Z", "quarter"), "2026-Q4");
  });

  it("opens a quarter on the range of its three months, the end left out", () => {
    assert.deepEqual(rangeOf("2026-08-20T00:00:00Z", "quarter"), {
      from: "2026-07-01T00:00:00.000Z",
      to: "2026-10-01T00:00:00.000Z",
    });
    assert.deepEqual(rangeOf("2026-11-20T00:00:00Z", "quarter"), {
      from: "2026-10-01T00:00:00.000Z",
      to: "2027-01-01T00:00:00.000Z",
    });
  });

  it("names no range for a unit that is not in the calendar", () => {
    assert.equal(rangeNamed("2026-13", "month"), undefined);
    assert.equal(rangeNamed("2025-W53", "week"), undefined, "2025 has 52 weeks");
    assert.equal(rangeNamed("2026-W53", "week")?.from, "2026-12-28T00:00:00.000Z");
  });

  it("reads the year a date writes, whatever it is", () => {
    assert.equal(cutTo("0099-02-03", "week"), "0099-W06");
    assert.deepEqual(rangeNamed("0099-02", "month"), {
      from: "0099-02-01T00:00:00.000Z",
      to: "0099-03-01T00:00:00.000Z",
    });
  });

  it("leaves alone what is not a date", () => {
    assert.equal(cutTo("utf-8", "month"), "utf-8");
    assert.equal(cutTo(null, "month"), null);
  });

  it("cuts a date-time on the caller's clock, and never moves a calendar date", () => {
    const zone = "America/La_Paz";
    assert.equal(cutTo("2026-12-01T02:00:00Z", "month", zone), "2026-11");
    assert.equal(partOf("2026-12-01T02:00:00Z", "hour", zone), 22);
    assert.deepEqual(rangeOf("2026-12-15T12:00:00Z", "month", zone), {
      from: "2026-12-01T04:00:00+00:00",
      to: "2027-01-01T04:00:00+00:00",
    });
    assert.deepEqual(rangeOf("2026-12-01T02:00:00Z", "month", zone), {
      from: "2026-11-01T04:00:00+00:00",
      to: "2026-12-01T04:00:00+00:00",
    });
    assert.equal(cutTo("2026-12-01", "month", zone), "2026-12");
    assert.equal(partOf("2026-12-01", "day_of_month", zone), 1);
    assert.throws(
      () => cutTo("2026-12-01T02:00:00Z", "month", "La Paz"),
      (error: unknown) =>
        error instanceof InvalidCriteria &&
        error.message === "'La Paz' is not a timezone name",
    );
  });
});

describe("a pivot", () => {
  it("crosses two axes and folds the cells", () => {
    const pivot = pivotOf(rows, {
      rows: ["encoding"],
      columns: [["registered_at", "month"]],
      measures: { total: measure.sum("row_count") },
    });

    assert.deepEqual(pivot.rows, [["latin-1"], ["utf-8"]], "in the order of their values");
    assert.deepEqual(pivot.columns, [["2026-01"], ["2026-02"], ["2026-03"]]);
    assert.equal(cellOf(pivot, ["utf-8"], ["2026-01"])?.count, 2);
    assert.equal(cellOf(pivot, ["utf-8"], ["2026-01"])?.measures?.total, 1500);
    assert.equal(
      cellOf(pivot, ["latin-1"], ["2026-01"]),
      undefined,
      "a pivot is mostly holes",
    );
  });

  it("folds its margins from the rows, never from the cells", () => {
    const pivot = pivotOf(rows, {
      rows: ["encoding"],
      columns: [],
      measures: { average: measure.avg("row_count") },
    });
    assert.equal(pivot.total?.count, 5);
    assert.equal(
      pivot.total?.measures?.average,
      2250,
      "an average of averages is not an average",
    );
  });

  it("puts the axes in the order of their values, the empty one last", () => {
    const kept = [null, "b", "a", undefined].map((encoding, at) => ({ encoding, row: at }));
    const pivot = pivotOf(kept, { rows: ["encoding"], columns: [] });
    assert.deepEqual(
      pivot.row_margin?.map((one) => [one.row, one.count]),
      [
        [["a"], 1],
        [["b"], 1],
        [[null], 2],
      ],
    );
  });

  it("crosses a part of a date, and folds a decimal digit by digit", () => {
    const amounts: Meta = {
      ...datasetMeta,
      fields: {
        id: { type: "text", nullable: false, sortable: true, ops: [], kind: "scalar" },
        day: { type: "date", nullable: false, sortable: true, ops: [], kind: "scalar" },
        amount: {
          type: "number",
          exact: true,
          nullable: false,
          sortable: true,
          ops: [],
          kind: "scalar",
        },
      },
    };
    const paid = [
      { id: "a", day: "2025-03-01", amount: "0.10" },
      { id: "b", day: "2026-03-31", amount: "0.20" },
    ];
    const pivot = pivotOf(
      paid,
      {
        rows: [{ field: "day", part: "month" }],
        columns: [["day", "year"]],
        measures: { paid: measure.sum("amount") },
      },
      "America/La_Paz",
      amounts,
    );
    assert.deepEqual(pivot.rows, [[3]], "a day is no instant: it stays in March");
    assert.deepEqual(pivot.columns, [["2025"], ["2026"]]);
    assert.equal(pivot.total?.measures?.paid, "0.30");
  });

  it("places the choices of an axis as the model declares them, and any other value after", () => {
    const priority = {
      ...datasetMeta.fields["encoding"]!,
      choices: ["low", "high", "urgent"],
    };
    const pivot = pivotOf(
      ["urgent", null, "gone", "high", "low"].map((one) => ({ priority: one })),
      { rows: ["priority"], columns: [] },
      undefined,
      { ...datasetMeta, fields: { priority } },
    );
    assert.deepEqual(pivot.rows, [["low"], ["high"], ["urgent"], ["gone"], [null]]);
  });

  it("cuts a column on the caller's clock", () => {
    const pivot = pivotOf(
      [{ encoding: "utf-8", registered_at: "2026-12-01T02:00:00.000Z" }],
      { rows: ["encoding"], columns: [["registered_at", "month"]] },
      "America/La_Paz",
    );
    assert.deepEqual(pivot.columns, [["2026-11"]]);
  });
});

describe("grouping a path, a fold, and a date on the caller's clock", () => {
  const relation =
    "a memory repository cannot group by 'customer.country' across a relation; " +
    "a path to another record is answered by the database adapter";

  it("refuses a path and a relation, and a to-many when it is asked directly", () => {
    assert.throws(
      () => answerGroups(rows, criteria().groupBy("customer.country"), datasetMeta),
      (error: unknown) => error instanceof ProgrammingError && error.message === relation,
    );

    const withCustomer: Meta = {
      ...datasetMeta,
      fields: {
        ...datasetMeta.fields,
        customer: {
          type: "many2one",
          nullable: true,
          sortable: false,
          ops: [],
          kind: "relation",
        },
      },
    };
    assert.throws(
      () => answerGroups(rows, criteria().groupBy("customer"), withCustomer),
      (error: unknown) =>
        error instanceof ProgrammingError &&
        error.message === relation.replace("customer.country", "customer"),
    );

    assert.throws(
      () => groupsOf(rows, criteria<Dataset>().groupBy("runs" as never).value, datasetMeta),
      ProgrammingError,
    );
    // A database says it is a to-many; memory holds no relation at all, and says that.
    assert.throws(
      () => answerGroups(rows, criteria<Dataset>().groupBy("runs" as never), datasetMeta),
      (error: unknown) =>
        error instanceof ProgrammingError && error.message.includes("'runs'"),
    );
  });

  it("refuses a fold the field does not take, and a field that is not there", () => {
    const withPrice: Meta = {
      ...datasetMeta,
      fields: {
        ...datasetMeta.fields,
        price: {
          type: "number",
          nullable: true,
          sortable: false,
          ops: ["="],
          kind: "scalar",
          aggregates: [],
        },
      },
    };
    assert.throws(
      () =>
        answerGroups(
          rows,
          criteria()
            .groupBy("encoding")
            .measures({ total: measure.sum("price") }),
          withPrice,
        ),
      (error: unknown) =>
        error instanceof InvalidCriteria &&
        error.message === "'sum' does not fold 'price': its type folds nothing",
    );
    assert.throws(
      () =>
        answerGroups(
          rows,
          criteria()
            .groupBy("encoding")
            .measures({ total: measure.sum("x") }),
          datasetMeta,
        ),
      (error: unknown) =>
        error instanceof InvalidCriteria && error.message === "'x': no such field to fold",
    );
  });

  it("puts a date-time with no value in the empty group, and opens that group", () => {
    const dated: Dataset[] = [
      { ...rows[0]!, dataset_id: "late", registered_at: "2026-12-15T12:00:00.000Z" },
      { ...rows[0]!, dataset_id: "empty", registered_at: null as unknown as string },
    ];
    const meta: Meta = {
      ...datasetMeta,
      fields: {
        ...datasetMeta.fields,
        registered_at: {
          ...datasetMeta.fields.registered_at!,
          nullable: true,
          ops: [...datasetMeta.fields.registered_at!.ops, "is null"],
        },
      },
    };
    const asc = answerGroups(
      dated,
      criteria<Dataset>().groupBy(["registered_at", "month"]),
      meta,
    );
    assert.deepEqual(
      asc.rows.map((one) => one.value),
      ["2026-12", null],
    );
    const desc = answerGroups(
      dated,
      criteria<Dataset>().groupBy(["registered_at", "month"]).orderGroups("-registered_at"),
      meta,
    );
    assert.equal(desc.rows[0]!.value, null);
    const empty = asc.rows.find((one) => one.value === null)!;
    assert.deepEqual(empty.criteria.selection, {
      field: "registered_at",
      operator: "=",
      value: null,
    });
    assert.deepEqual(
      answer(dated, empty.criteria, meta).rows.map((one) => one.dataset_id),
      ["empty"],
    );
  });

  it("opens a month in La Paz on that zone's midnights, and a date on its own days", () => {
    const zone = "America/La_Paz";
    const orders = [
      { ...rows[0]!, dataset_id: "night", registered_at: "2026-12-01T02:00:00.000Z" },
      { ...rows[0]!, dataset_id: "day", registered_at: "2026-12-15T12:00:00.000Z" },
    ];
    const page = answerGroups(
      orders,
      criteria<Dataset>().groupBy(["registered_at", "month"]),
      datasetMeta,
      zone,
    );
    assert.deepEqual(
      page.rows.map((one) => one.value),
      ["2026-11", "2026-12"],
    );
    const december = page.rows[1]!;
    assert.deepEqual(december.criteria.selection, {
      all: [
        { field: "registered_at", operator: ">=", value: "2026-12-01T04:00:00+00:00" },
        { field: "registered_at", operator: "<", value: "2027-01-01T04:00:00+00:00" },
      ],
    });
    assert.deepEqual(
      answer(orders, december.criteria, datasetMeta).rows.map((one) => one.dataset_id),
      ["day"],
    );

    const dateMeta: Meta = {
      aggregate: "Dated",
      identity: "id",
      default_order: "id",
      fields: {
        id: { type: "text", nullable: false, sortable: true, ops: ["="], kind: "scalar" },
        on: {
          type: "date",
          nullable: false,
          sortable: true,
          ops: ["=", ">=", "<"],
          kind: "scalar",
        },
      },
    };
    const days = answerGroups(
      [
        { id: "a", on: "2026-12-01" },
        { id: "b", on: "2026-11-30" },
      ],
      criteria<{ id: string; on: string }>().groupBy(["on", "month"]),
      dateMeta,
      zone,
    );
    assert.deepEqual(
      days.rows.map((one) => one.value),
      ["2026-11", "2026-12"],
    );
    assert.deepEqual(days.rows[1]!.criteria.selection, {
      all: [
        { field: "on", operator: ">=", value: "2026-12-01" },
        { field: "on", operator: "<", value: "2027-01-01" },
      ],
    });

    const hours = answerGroups(
      orders,
      criteria<Dataset>().groupBy({ field: "registered_at", part: "hour" }),
      datasetMeta,
      zone,
    );
    assert.equal(hours.rows.find((one) => one.value === 22)?.count, 1);

    assert.throws(
      () =>
        answerGroups(
          orders,
          criteria<Dataset>().groupBy(["registered_at", "month"]),
          datasetMeta,
          "Not/AZone",
        ),
      /'Not\/AZone' is not a timezone name/,
    );
  });
});
