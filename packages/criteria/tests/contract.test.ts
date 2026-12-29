/**
 * The contract a bounded context publishes, read into the definition the engine uses.
 *
 * `contract-parity.json`, right beside this file, is written by the Python framework's suite
 * (`tests/ddd/metamodel/test_contract.py`, `make criteria-contract`): each contract as a
 * discovery document carries it — JSON Schema with `x-sincpro` — and the description Python
 * holds of the same entity. **This proves `metaFromContract` reads what Python writes into
 * what Python means**, field by field.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { Contract, Formula } from "@sincpro/criteria";
import { matches, metaFromContract, valueOf, versionOf } from "@sincpro/criteria";

interface Case {
  name: string;
  contract: Contract;
  expected: Record<string, unknown>;
}

interface FormulaCase {
  name: string;
  formula: Formula;
  record: Record<string, unknown>;
  expected: number | string | null;
}

const fixtures = JSON.parse(
  readFileSync(new URL("./contract-parity.json", import.meta.url), "utf8"),
) as { cases: Case[]; formulas: FormulaCase[] };

describe("a published contract, read into the engine's definition", () => {
  for (const one of fixtures.cases) {
    it(`reads ${one.name} as Python describes it`, () => {
      assert.deepEqual(metaFromContract(one.contract), one.expected);
    });
  }

  it("keeps whose record a key names, and keeps the key a scalar", () => {
    // As sincpro_framework publishes `project_id: EntityID[Project]` (its own context) and
    // `tenant_id: EntityID[Tenant] | None` (a `Reference` to another context).
    const issue = metaFromContract({
      type: "object",
      properties: {
        project_id: { type: "string", "x-sincpro": { type: "text", relation: "Project" } },
        tenant_id: {
          anyOf: [{ type: "string" }, { type: "null" }],
          "x-sincpro": { type: "text", relation: "auth.Tenant" },
        },
      },
    } as Contract);

    assert.equal(issue.fields.project_id!.relation, "Project");
    assert.equal(issue.fields.project_id!.kind, "scalar");
    assert.equal(issue.fields.tenant_id!.relation, "auth.Tenant");
    assert.equal(issue.fields.tenant_id!.kind, "scalar");
    assert.equal(issue.fields.tenant_id!.nullable, true);
  });

  it("answers the version the contract carries, which a page's version is compared with", () => {
    const order = fixtures.cases.find((one) => one.name === "Order")!;
    assert.equal(versionOf(order.contract), order.contract["x-sincpro"]?.version);
    assert.match(versionOf(order.contract) ?? "", /^[0-9a-f]{64}$/);
  });

  it("checks offline what a value holds, as the server does on construction", () => {
    const order = metaFromContract(
      fixtures.cases.find((one) => one.name === "Order")!.contract,
    );
    const qty = order.fields.lines!.definition!.fields.qty!.holds!;

    assert.equal(matches({ value: 3 }, qty), true);
    assert.equal(matches({ value: 0 }, qty), false);
  });

  it("says what a change of a field reaches, so a form asks the server only then", () => {
    const order = metaFromContract(
      fixtures.cases.find((one) => one.name === "Order")!.contract,
    );

    assert.deepEqual(order.fields.lines!.affects, ["total"]);
    assert.deepEqual(order.fields.stage!.judged_by, ["delivery_when_confirmed"]);
    assert.equal(order.fields.note!.affects, undefined);
  });
});

describe("a relation, described by the contract of what it points at", () => {
  it("reads its definition from the document's other schemas, one level deep", () => {
    const order = fixtures.cases.find((one) => one.name === "Order")!.contract;
    const read = metaFromContract(order, order.$defs ?? {});

    assert.equal(read.fields.buyer!.definition?.aggregate, "Buyer");
    assert.deepEqual(Object.keys(read.fields.buyer!.definition!.fields), [
      "id",
      "created_at",
      "updated_at",
      "version",
      "name",
    ]);
  });

  it("is left undescribed when the document does not hold it", () => {
    const order = fixtures.cases.find((one) => one.name === "Order")!.contract;
    assert.equal(metaFromContract(order).fields.buyer!.definition, undefined);
  });
});

describe("a computation written down, answered as the server answers it", () => {
  for (const one of fixtures.formulas) {
    it(one.name, () => {
      assert.deepEqual(valueOf(one.formula, one.record), one.expected);
    });
  }

  it("answers nothing when a field it reads is empty", () => {
    const doubled: Formula = { op: "*", args: [{ $: "field", name: "qty" }, 2] };
    assert.equal(valueOf(doubled, { qty: null }), null);
  });

  it("answers `undefined` when the record in hand does not say, so whoever asked knows", () => {
    const total: Formula = {
      op: "-",
      args: [
        { op: "sum", of: "lines", each: { $: "field", name: "amount" }, from: "0" },
        { $: "field", name: "discount" },
      ],
    };
    const lines = [{ amount: "25.50" }];

    assert.equal(valueOf(total, { discount: "2.00", lines }), "23.50");
    assert.equal(valueOf(total, { discount: "2.00", lines: [] }), "-2.00");
    assert.equal(valueOf(total, { discount: "2.00" }), undefined, "nobody brought the lines");
    assert.equal(valueOf(total, { lines }), undefined, "nobody brought the discount");
    assert.equal(
      valueOf(total, { discount: "2.00", lines: { items: lines, cursor: null } }),
      "23.50",
      "a page that is the last one is every line",
    );
    assert.equal(
      valueOf(total, {
        discount: "2.00",
        lines: { items: lines, count: { value: 7, exact: true }, cursor: null },
      }),
      undefined,
      "the last page of a walk is not the whole of them",
    );
    assert.equal(
      valueOf(total, { discount: "2.00", lines: { items: lines, cursor: "more" } }),
      undefined,
      "the first page of many is not a total",
    );
  });
});

describe("a to-many published as the collection a read answers", () => {
  const contract: Contract = {
    type: "object",
    properties: {
      id: { type: "string", "x-sincpro": { type: "text" } },
      entries: {
        type: "object",
        properties: {
          items: { type: "array", items: { $ref: "#/$defs/Entry" } },
          count: { anyOf: [{ $ref: "#/$defs/Count" }, { type: "null" }] },
          cursor: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
        "x-sincpro": {
          type: "one2many",
          relation: "Entry",
          many: true,
          identified_by: "ledger_id",
          reference: true,
        },
      },
    },
    "x-sincpro": { entity: "Ledger", identity: "id" },
  };
  const entry: Contract = {
    type: "object",
    properties: { amount: { type: "string", "x-sincpro": { type: "number", exact: true } } },
    "x-sincpro": { entity: "Entry", identity: "id" },
  };

  it("is a relation that says it is a reference, its definition the related contract's", () => {
    const field = metaFromContract(contract, { Entry: entry }).fields["entries"];

    assert.equal(field?.kind, "relation");
    assert.equal(field?.many, true);
    assert.equal(field?.reference, true);
    assert.equal(field?.identified_by, "ledger_id");
    assert.deepEqual(Object.keys(field?.definition?.fields ?? {}), ["amount"]);
  });
});

describe("a to-many held as its collection answers a filter through it, and fills a page", () => {
  it("reads the collection's items, as the server does", async () => {
    const { matches, recordsOf } = await import("@sincpro/criteria");
    const record = {
      id: "l1",
      entries: {
        items: [{ amount: "5" }, { amount: "0" }],
        count: { value: 2, exact: true },
        cursor: null,
      },
    };

    assert.equal(
      matches(record, {
        through: "entries",
        selection: { field: "amount", operator: "=", value: "5" },
      } as never),
      true,
    );
    assert.deepEqual(
      recordsOf({
        ledgers: { items: [record], count: null, cursor: null },
        cursor: null,
      } as never),
      [record],
    );
  });
});
