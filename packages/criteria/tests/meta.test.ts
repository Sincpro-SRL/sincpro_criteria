import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Meta } from "@sincpro/criteria";
import {
  fieldsThatFilter,
  fieldsThatGroup,
  fieldsThatSort,
  isFilterable,
  isRelational,
  labelOf,
  nameOf,
  operatorsFor,
  searchOver,
} from "@sincpro/criteria";

import { datasetMeta } from "./fixtures";

describe("what the definition says can be asked", () => {
  it("offers a field's operators without carrying a table", () => {
    assert.deepEqual(operatorsFor(datasetMeta, "encoding"), [
      "=",
      "!=",
      "in",
      "not in",
      "like",
    ]);
    assert.deepEqual(operatorsFor(datasetMeta, "gone"), []);
  });

  it("does not offer a relation as the target of a filter", () => {
    assert.equal(isFilterable(datasetMeta.fields.runs!), false);
    assert.equal(isRelational(datasetMeta.fields.runs!), true);
    assert.ok(!fieldsThatFilter(datasetMeta).includes("runs"));
  });

  it("offers a nullable column to order by, and never a list", () => {
    assert.ok(fieldsThatSort(datasetMeta).includes("producer_id"));
    assert.ok(fieldsThatSort(datasetMeta).includes("registered_at"));
    assert.ok(!fieldsThatSort(datasetMeta).includes("tags"));
  });

  it("offers for grouping what can be asked about and is not a relation", () => {
    const grouped = fieldsThatGroup(datasetMeta);
    assert.ok(grouped.includes("encoding"));
    assert.ok(!grouped.includes("runs"));
  });

  it("offers a to-one the model marks groupable, and never a to-many", () => {
    const meta: Meta = {
      ...datasetMeta,
      fields: {
        ...datasetMeta.fields,
        customer: {
          type: "many2one",
          nullable: true,
          sortable: false,
          ops: [],
          kind: "relation",
          groupable: true,
        },
        encoding: { ...datasetMeta.fields.encoding!, groupable: false },
      },
    };
    const grouped = fieldsThatGroup(meta);
    assert.ok(grouped.includes("customer"));
    assert.ok(!grouped.includes("encoding"));
    assert.ok(!grouped.includes("runs"));
  });
});

describe("the words a screen shows", () => {
  it("takes them from the model, in the language it is showing", () => {
    assert.equal(labelOf(datasetMeta, "row_count", "es"), "Filas");
    assert.equal(labelOf(datasetMeta, "row_count", "fr"), "Rows");
    assert.equal(nameOf(datasetMeta, "es"), "Conjuntos");
  });

  it("falls back to the field's own name rather than showing nothing", () => {
    assert.equal(labelOf(datasetMeta, "tags"), "tags");
  });
});

describe("a search box", () => {
  it("asks every text field the model says takes like", () => {
    const search = searchOver(datasetMeta, "labs");
    assert.deepEqual(search, {
      any: [
        { field: "dataset_id", operator: "like", value: "labs" },
        { field: "name", operator: "like", value: "labs" },
        { field: "encoding", operator: "like", value: "labs" },
        { field: "producer_id", operator: "like", value: "labs" },
      ],
    });
  });

  it("is no filter at all when nothing was typed", () => {
    assert.equal(searchOver(datasetMeta, "   "), undefined);
  });
});

describe("a definition that has not arrived yet", () => {
  it("answers empty and undefined, never throws, for null or undefined meta", () => {
    for (const meta of [null, undefined] as const) {
      assert.deepEqual(operatorsFor(meta, "encoding"), []);
      assert.deepEqual(fieldsThatFilter(meta), []);
      assert.deepEqual(fieldsThatSort(meta), []);
      assert.deepEqual(fieldsThatGroup(meta), []);
      assert.equal(labelOf(meta, "row_count"), "row_count"); // the field's own name, as-is
      assert.equal(nameOf(meta), ""); // no aggregate name to fall back to either
      assert.equal(searchOver(meta, "labs"), undefined);
    }
  });
});

describe("a field a module adds to the entity", () => {
  const moveMeta: Meta = {
    aggregate: "Move",
    identity: "id",
    default_order: "-id",
    fields: {
      id: { type: "text", nullable: false, sortable: true, ops: ["=", "in"], kind: "scalar" },
      number: {
        type: "text",
        nullable: false,
        sortable: true,
        ops: ["=", "like"],
        kind: "scalar",
      },
      route: {
        type: "text",
        nullable: true,
        sortable: false,
        ops: ["=", "like", "is null"],
        kind: "scalar",
        owner: "MoveDelivery",
      },
    },
  };

  it("keeps whose it is", () => {
    assert.equal(moveMeta.fields.route!.owner, "MoveDelivery");
    assert.equal(moveMeta.fields.number!.owner, undefined);
  });

  it("is offered to filter by, like any other field", () => {
    assert.ok(fieldsThatFilter(moveMeta).includes("route"));
    assert.deepEqual(operatorsFor(moveMeta, "route"), ["=", "like", "is null"]);
  });

  it("is not offered to order by, because a record may lack the module", () => {
    assert.ok(!fieldsThatSort(moveMeta).includes("route"));
    assert.ok(fieldsThatSort(moveMeta).includes("number"));
  });

  it("is kept when a definition is narrowed to what a specification names", () => {
    const narrowed = JSON.parse(JSON.stringify(moveMeta)) as Meta;
    assert.equal(narrowed.fields.route!.owner, "MoveDelivery");
  });
});
