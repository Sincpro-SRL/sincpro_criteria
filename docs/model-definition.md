# The model definition: what may be asked, checked before sending

Every page a source answers can carry the **model definition** (`Meta`): which fields exist, which
operators each takes, which sort and group, their labels and choices in each language, and how a
typed text finds a record. `metaFromContract` reads it from the contract the backend publishes;
`validate` checks a criteria against it before it leaves, and `explain` reads it out loud.

## The problem: a filter form that asks for what the server cannot answer

A customer list offers a column menu, a filter builder and a search box. Hard-coded in the client,
the menu offers ordering by `tags` (a list, which has no order to page by), the filter builder
offers `>` on a text field, the labels are English only, and a shared link written against last
month's schema names a field that was renamed. The server answers with an error the user cannot
act on, or quietly with a different set of rows.

## The engineering concept

- **Metadata-driven UI**: the form is built from a description the server publishes, as Odoo
  builds views from `fields_get` and admin tools build forms from a schema.
- **[JSON Schema](https://json-schema.org/)** as the contract: the backend publishes each model as
  JSON Schema with its own vocabulary under `x-sincpro`, inside the OpenAPI, OpenRPC or MCP
  discovery document its wire serves.
- **Tolerant Reader** ([Fowler](https://martinfowler.com/bliki/TolerantReader.html)): a condition
  the model cannot answer is dropped and reported, so an old link still opens.

## How the industry solves it, and the alternatives

| Approach                                   | How                                                          | Trade-off                                                                      |
| ------------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Hard-coded columns and filters per screen  | The client knows the model                                   | Drifts from the server; one more schema to maintain                            |
| Generated types only (OpenAPI codegen)     | Field names at compile time                                  | No operators, labels or sortability at run time                                |
| GraphQL introspection                      | Types and arguments from the schema                          | Rich types; filter semantics are each server's own                             |
| Sincpro `Meta` from the published contract | Operators, sortability, labels, choices and search per field | The client shows only what the engine answers; checked offline with `validate` |

## How Sincpro does it, and why

- **Described once, by the backend.** `metaFromContract(schema)` reads the contract; a source given
  `meta` attaches it to every page, and each answer says only which `model_version` it is. Another
  version than `versionOf(contract)` means: load the document again.
- **Two kinds of failure.** `validate` answers `dropped` — the condition disappears and the read
  still runs, which always widens the result — and `refused` — the whole request would fail, such
  as ordering by a list or a relation. A menu greys a refused entry out.
- **The vocabulary is the engine's.** The operators are the symbols the definition publishes in
  `ops`; there is no table translating `gt` to `>`.
- **A read that can be printed.** `explain(q, { meta, locale })` writes the criteria as a sentence,
  for a «what am I looking at» bar, a log line or a test.

```mermaid
flowchart LR
    Doc["/openapi.json · /openrpc.json<br/>x-sincpro contract"] --> MC["metaFromContract"]
    MC --> Meta["Meta"]
    Meta --> UI["fieldsThatFilter · operatorsFor<br/>labelOf · choicesOf · searchOver"]
    Meta --> V["validate(q, meta)"]
    V -->|"dropped: still runs"| Send["send"]
    V -->|"refused: would fail"| Grey["grey the entry out"]
```

## Executable example

A definition that knows three fields. An unknown field is dropped, ordering by a list is refused,
and the read prints in Spanish:

```ts runnable
import assert from "node:assert/strict";

import type { Meta } from "@sincpro/criteria";
import { criteria, explain, fieldsThatSort, operatorsFor, validate } from "@sincpro/criteria";

const customers: Meta = {
  aggregate: "Customer",
  identity: "customer_id",
  default_order: "-customer_id",
  name: { default: "Customers", es: "Clientes" },
  fields: {
    customer_id: {
      type: "text",
      nullable: false,
      sortable: true,
      ops: ["=", "in"],
      kind: "scalar",
    },
    credit: {
      type: "integer",
      nullable: false,
      sortable: true,
      ops: ["=", "<", ">", "between"],
      kind: "scalar",
      label: { default: "Credit", es: "Crédito" },
    },
    tags: {
      type: "text[]",
      nullable: false,
      sortable: false,
      ops: ["contains"],
      kind: "scalar",
    },
  },
};

assert.deepEqual(operatorsFor(customers, "credit"), ["=", "<", ">", "between"]);
assert.ok(!fieldsThatSort(customers).includes("tags"));

const {
  criteria: checked,
  dropped,
  refused,
} = validate(
  criteria().selection(["segment", "=", "retail"], ["credit", ">", 1000]).order("tags"),
  customers,
);
assert.deepEqual(dropped, [{ field: "segment", reason: "unknown_field" }]);
assert.equal(refused[0]?.reason, "not_sortable");
assert.deepEqual(checked.selection, { field: "credit", operator: ">", value: 1000 });

assert.equal(
  explain(criteria().selection(["credit", ">", 1000]).limit(50), {
    meta: customers,
    locale: "es",
  }),
  "Clientes, where Crédito > 1000, 50 per page",
);
```

## Reference

### What the model says about itself

The model is described once: the bounded context publishes it as a contract — JSON Schema with
the framework's vocabulary under `x-sincpro` — in the discovery document its wire serves
(OpenAPI's `components.schemas`, OpenRPC's, MCP's, or the file `export_metamodel` writes).
`metaFromContract` reads it into the definition everything here takes; hand it to the source and
every page carries it, while each answer says only which version of the model it is
(`model_version`, compared with `versionOf(contract)` — another one means: load the document
again). A filter form, a column menu and a search box are built from it, so a client can never
ask for a field it was not shown:

```ts
const document = await (await fetch("/openapi.json")).json();
const meta = metaFromContract(document.components.schemas.Dataset);
const datasets = resource<Dataset>(restSource("/datasets", { meta }));
```

```ts
fieldsThatFilter(meta); // what a filter may name
fieldsThatSort(meta); // never a list; a nullable column orders NULL first, then last descending
operatorsFor(meta, "row_count"); // ["=", "!=", "<", "<=", ">", ">=", "between", "in", "not in"]
labelOf(meta, "row_count", "es"); // "Filas"
choicesOf(meta, "priority", "es"); // [{value: "high", label: "Alta"}, …] — a select over an enum
choiceLabelOf(meta, "priority", "high", "es"); // "Alta"; the value itself when the enum named it nothing
searchOver(meta, typed); // the entity's own search template, else `like` over every text field
matching(meta, typed); // what a many2one select sends: the template, 8 references
```

`meta.search` is the entity's `DEFAULT_LITERAL_SEARCH`: a criteria whose `selection` holds
`dynamic.param("text")` where the typed text goes. `searchOver` and `matching` fill it exactly
as the engine's own `matching` does, so a select finds what the backend's select would: word by
word, each word in some field the template searches — `factura 2026` finds the record holding
`factura` in one field and `2026` in another, and a code such as `T-1` stays one word.

When the rows came from somewhere that says nothing about them, `describeRows(rows)` reads a
definition off the rows themselves: a column of `"2026-03-07"` holds days, one with a time holds
instants.

### What the engine would answer, checked before sending

```ts
const { criteria: checked, dropped, refused } = validate(q, meta);
```

- **dropped** — the condition disappears and the read still runs. An unknown field, an
  operator a type does not take, a value that will not read. A dropped filter always _widens_
  the result, so saying it out loud is enough — and a shared link outlives the schema it was
  written against.
- **refused** — the whole request would fail, for an answer without that part would be another
  question's: ordering by a field that has no order to page by (a list, a translation, a
  relation), grouping by a value that is several or by a month cut out of a number, a name no
  group answers. Each carries a `reason` and the server's own `message`. A menu can grey the
  entry out instead of finding out later. A nullable column is not refused: `NULL` comes first ascending and last descending,
  where the server's `ORDER BY` puts it, so a cursor minted on either side reads on the other.

### Reading it out loud

```ts
explain(q, { meta, locale: "es" });
// 'Conjuntos, where Codificación = "utf-8" and Filas > 1000, by Registrado ↓, 100 per page'
```

A read that can be printed is a read that can be logged, diffed in a test, shown in a "what am
I looking at" bar, and understood by an agent that did not build it.

## What it does not do

- It does not fetch the contract. The application reads its discovery document once and hands
  the schema to `metaFromContract`.
- `validate` does not replace the server's validation: the server checks every criteria it
  receives; `validate` lets a screen know first.
