# The in-memory engine

`@sincpro/criteria/engine` answers a criteria over rows already in hand: `matches` and `filtered`
evaluate a filter, and the rest of the machine sorts, mints and reads keyset cursors, groups,
folds measures and pivots. It is the engine behind `fromRows`, and it answers the same way as the
backend's SQL, including where SQL is odd.

## The problem: the same filter, two answers

A mobile app keeps the customers it downloaded and filters them offline; the web app sends the
same filter to the server. If the phone treats `NULL` as an empty string, `like` as
case-sensitive, or orders `NULL` last where the database orders it first, the two screens show
different customers for one filter, and a cursor minted on the phone cannot resume on the server.

## The engineering concept

- **Specification evaluated in memory** ([Evans & Fowler](https://martinfowler.com/apsupp/spec.pdf)):
  the same predicate that becomes SQL is also a function over an object.
- **SQL's [three-valued logic](https://en.wikipedia.org/wiki/Three-valued_logic#SQL)**: a missing
  value is not more, less or like anything; asked for with `= null`, it is found.
- **Contract tests** ([Fowler](https://martinfowler.com/bliki/ContractTest.html)): one set of
  cases, run against both implementations, keeps them equal.

## How the industry solves it, and the alternatives

| Approach                              | How                                                         | Trade-off                                                |
| ------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| `Array.filter` with ad-hoc predicates | A function per screen                                       | Easy; each screen's semantics differ from the database's |
| An embedded database (SQLite in WASM) | Real SQL in the browser                                     | Exact SQL; a runtime and a schema to ship and migrate    |
| A query library (Mingo, sift.js)      | MongoDB-style queries over objects                          | Mature; another grammar than the backend's               |
| Sincpro engine                        | The criteria grammar, held to the backend by a parity suite | Same answers, same cursors, no dependencies              |

## How Sincpro does it, and why

- **One grammar, one contract.** Three files are written in `sincpro_framework` and copied byte for
  byte (`make sync-parity`); its memory store, SQLite, PostgreSQL and this engine must answer
  every case alike: `criteria-parity.json` (which records a filter keeps),
  `criteria-resolution.json` (what a dynamic value reads to) and `criteria-answers.json` (whole
  readings: pages, order, cursors, what is dropped, clocks, groups and their measures, and what is
  refused, with its words).
- **SQL's oddities on purpose.** `NULL` is not more nor less than anything; two lists compare by
  their members; `like` and `starts with` ignore case and accents (`fold`), and `%` and `_` are
  the text itself. A nullable column orders `NULL` first ascending and last descending, as
  `ORDER BY` does.
- **Decimals never go through `Number`.** A field the model marks `exact` is compared, summed and
  averaged digit by digit, and answered as text: `"0.10"` and `"0.20"` sum `"0.30"`.
- **Cursors cross.** A keyset token minted here is read by the server, and the other way round.

```mermaid
flowchart LR
    Cases["criteria-parity.json · criteria-answers.json<br/>written in sincpro_framework"] --> Py["memory · SQLite · PostgreSQL"]
    Cases --> Ts["this engine<br/>matches · answer · answerGroups"]
    Py --> Same{"same answers"}
    Ts --> Same
```

## Executable example

A filter answered over rows in hand agrees with SQL: a product without a parent is not «other than
P-1», and text matches without case or accents:

```ts runnable
import assert from "node:assert/strict";

import { filtered, matches } from "@sincpro/criteria";

type Product = { code: string; name: string; parent_id: string | null };

const products: Product[] = [
  { code: "P-1", name: "Impresión láser", parent_id: null },
  { code: "P-2", name: "Toner", parent_id: "P-1" },
];

assert.equal(
  matches(products[0]!, { field: "name", operator: "like", value: "impresion" }),
  true,
);
assert.equal(
  matches(products[0]!, { field: "parent_id", operator: "!=", value: "P-1" }),
  false,
);
assert.deepEqual(
  filtered(products, { field: "parent_id", operator: "=", value: null }).map((p) => p.code),
  ["P-1"],
);
```

A whole reading is answered on the clock of whoever asks. At 02:00 UTC on 1 February it is still 31
January in La Paz, so the order placed then is not of February there:

```ts runnable
import { criteria, type Meta } from "@sincpro/criteria";
import { answer, answerGroups } from "@sincpro/criteria/engine";

const scalar = { nullable: false, sortable: true, kind: "scalar" } as const;
const orders: Meta = {
  aggregate: "Order",
  identity: "id",
  default_order: "id",
  fields: {
    id: { ...scalar, type: "text", ops: ["="] },
    placed_at: { ...scalar, type: "datetime", ops: ["=", ">=", "<", "between"] },
  },
};
const placed = [
  { id: "o1", placed_at: "2026-02-01T02:00:00Z" },
  { id: "o2", placed_at: "2026-02-03T15:00:00Z" },
];

const sinceFebruary = criteria().selection(["placed_at", ">=", "2026-02-01"]);
assert.deepEqual(
  answer(placed, sinceFebruary, orders, "America/La_Paz").rows.map((order) => order.id),
  ["o2"],
);
assert.deepEqual(
  answerGroups(
    placed,
    criteria().groupBy(["placed_at", "month"]),
    orders,
    "America/La_Paz",
  ).rows.map((month) => [month.value, month.count]),
  [
    ["2026-01", 1],
    ["2026-02", 1],
  ],
);
```

## Reference

### The read itself, over rows in hand

| Function                                          | Answers                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `matches(row, filter, meta?, resolution?)`        | whether one record answers the filter — a form's rule, a row just changed |
| `filtered(rows, filter, meta?, resolution?)`      | the records that answer it, in the order given                            |
| `answer(rows, criteria, meta, clock?)`            | the page a server would: filtered, ordered, paged, counted, masked        |
| `answerGroups(rows, criteria, meta, clock?)`      | the groups, each with its measures and the criteria that opens it         |
| `answerPivot(rows, criteria, axes, meta, clock?)` | two axes crossed, with their margins                                      |
| `valueOf(formula, record)`                        | what a computed field is worth; `undefined` when the record does not say  |

`matches` and `filtered` take the filter as it is written and compare the values as they are; with the
model's `meta`, by the type of each field ([how a value is read](criteria.md#how-a-value-is-read)).
The other three read the whole criteria as a server does: they drop and tell what the model
cannot answer, and throw what it refuses. A `clock` is a zone (`"America/La_Paz"`) or everything a
dynamic value reads (`{ timeZone, now, context }`); UTC without one.

The rest of the machine — sorting, keyset cursors, folds — is exported beside them, and a token
minted there is read by the server.

## What it does not do

- It follows no key: a filter crosses, and a `specification` brings, the records a row already holds
  (`lines`, `customer`), each by its own node — its filter, its order, its page. Grouping by a
  relation throws; the database answers it.
- It is not a database: no indexes, no joins, no transactions. It answers what is in memory.
- An instant has the milliseconds of a JavaScript `Date`: two that differ by less are one.
