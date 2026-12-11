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
- **SQL's [three-valued logic](https://en.wikipedia.org/wiki/Three-valued_logic#SQL)**: `NULL`
  compares to nothing; a condition on a missing value is neither true nor false.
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

- **One grammar, two engines, one suite.** `tests/criteria-parity.json` and
  `tests/criteria-resolution.json` are written in `sincpro_framework` and copied byte for byte
  (`make sync-parity`); the Python engine and this one must answer every case alike.
- **SQL's oddities on purpose.** `NULL` compares to nothing; two lists compare by their members;
  `like` and `starts with` ignore case and accents (`fold`), and `%` and `_` are the text itself.
  A nullable column orders `NULL` first ascending and last descending, as `ORDER BY` does.
- **Cursors cross.** A keyset token minted here is read by the server, and the other way round.

```mermaid
flowchart LR
    Cases["criteria-parity.json<br/>written in sincpro_framework"] --> Py["Python engine<br/>ddd/criteria/evaluate.py"]
    Cases --> Ts["this engine<br/>matches · filtered · sort · cursor"]
    Py --> Same{"same answers"}
    Ts --> Same
```

## Executable example

A filter answered over rows in hand agrees with SQL: `NULL` never compares, and text matches
without case or accents:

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
  filtered(products, { field: "parent_id", operator: "is null", value: true }).map(
    (p) => p.code,
  ),
  ["P-1"],
);
```

## Reference

### The read itself, over rows in hand

`matches(row, filter)` and `filtered(rows, filter)` answer the same filter over rows already
in hand, and agree with SQL including where SQL is odd: `NULL` compares to nothing, two lists
are compared by their members. The rest of the machine — sorting, keyset cursors, folds,
pivots — is `@sincpro/criteria/engine`, and a token minted there can be read by the server.

## What it does not do

- It holds no relations: crossing or grouping by a relation over rows in hand throws; the
  database adapter answers it.
- It is not a database: no indexes, no joins, no transactions. It answers what is in memory.
