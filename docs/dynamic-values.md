# Dynamic values: a value read when the filter runs

A condition's value may be a **dynamic value** — `dynamic.today()`, `dynamic.context("user_id")`,
`dynamic.period("this_month")` — stored as itself and read by the server when the filter runs.
A saved reading that says «today» means the day it is opened, and a client never states who the
user is.

## The problem: a saved filter that freezes the day it was saved

A collections team saves «invoices due before today, assigned to me». Written with literal
values, the saved filter holds `2026-03-15` and `ana` forever: next week it shows last week's
overdue list, and a colleague who opens the shared link sees Ana's invoices. Worse, a client that
writes `owner_id = "ana"` can write any other user's id.

## The engineering concept

- **Late binding** ([Wikipedia](https://en.wikipedia.org/wiki/Late_binding)): the value is named
  when the query is written and bound when it runs, as a prepared statement binds its parameters
  at execution.
- **Relative date ranges**: BI tools and log explorers store «last 30 days» or «this month», not
  two dates, so a dashboard stays current.
- **The server is the authority** on time and identity: its clock, its timezone and its
  authenticated context decide, never a value the client typed.

## How the industry solves it, and the alternatives

| Approach                                    | How                                                | Trade-off                                                              |
| ------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------- |
| Literal values computed on the client       | `new Date()` before sending                        | Freezes when saved; the client's clock and timezone                    |
| Odoo domain expressions (`context_today()`) | Python evaluated where the domain is used          | Powerful; arbitrary code in a filter                                   |
| Relative ranges in BI tools (`now-30d`)     | A small closed vocabulary of names                 | Safe and readable; limited to what the tool names                      |
| Sincpro dynamic values                      | A closed set of JSON nodes, resolved by the server | Saved readings stay current; a name outside the set is a compile error |

## How Sincpro does it, and why

- **A value, not a computation.** `dynamic.*` computes nothing: it returns the node that travels,
  `{"$": "today", "plus": {"days": -30}}`. `minus` and `startOf` are only a way of writing; the
  wire has one signed `plus` and `start_of`.
- **The server reads it.** Its clock, its context's timezone (UTC without one) and its context's
  keys (`dynamic.context("user_id")`). A client cannot say it is another user.
- **A closed vocabulary.** `today`, `now`, `context`, `param`, `period` and `field`. A name the
  engine does not have (`"this_mont"`) does not compile, and `meta.resolvers` lists what the
  backend reads so a filter builder offers «Today» from what the server says.
- **Both engines agree.** `resolve` reads a filter on the client with the instant it is given;
  `tests/criteria-resolution.json`, written by hand in `sincpro_framework`, holds both engines to
  the same answers.

```mermaid
sequenceDiagram
    participant UI as Saved reading
    participant S as sincpro_framework
    UI->>S: ["due", "<", {"$": "today"}], ["owner_id", "=", {"$": "context", "key": "user_id"}]
    S->>S: resolve with its clock, timezone and context
    S-->>UI: rows due before the server's today, owned by the caller
```

## Executable example

A dynamic value travels as itself; `resolve` reads it with the instant and context a test or a
form hint supplies:

```ts runnable
import assert from "node:assert/strict";

import { dynamic, resolve } from "@sincpro/criteria";

assert.deepEqual(dynamic.today({ minus: { days: 30 } }), { $: "today", plus: { days: -30 } });

const resolved = resolve(
  {
    all: [
      { field: "due", operator: "<", value: dynamic.today() },
      { field: "owner_id", operator: "=", value: dynamic.context("user_id") },
    ],
  },
  { now: new Date("2026-03-15T12:00:00Z"), context: { user_id: "ana" } },
);

assert.deepEqual(resolved, {
  all: [
    { field: "due", operator: "<", value: "2026-03-15" },
    { field: "owner_id", operator: "=", value: "ana" },
  ],
});
```

## Reference

### A value that is read when the filter runs

Some questions are not about a fixed value: «due before today», «mine», «the last 30 days». A
condition's value can be a **dynamic value**, stored as itself and read by the **server** when the
filter runs — so a saved reading that says `today` means the day it is opened, and a client can
never say it is another user.

```ts
import { criteria, dynamic } from "@sincpro/criteria";

criteria<Invoice>().selection(
  ["due", "<", dynamic.today()],
  ["owner_id", "=", dynamic.context("user_id")],
  ["posted_at", ">=", dynamic.today({ minus: { days: 30 }, startOf: "month" })],
  ["closed_at", "between", dynamic.period("this_month")],
  ["closed_at", "between", dynamic.period({ unit: "day", last: 30 })],
  ["total", ">", dynamic.field<Invoice>("credit_limit")],
);
```

`dynamic.*` computes nothing: each returns the object that travels — `{"$": "today", "plus":
{"days": -30}}` — and the server resolves it with its own clock, its own timezone and its own
context. `minus` and `startOf` are only a way of writing: the wire has the one signed `plus` and
`start_of`. A name the engine does not have (`"this_mont"`, a unit `day` where a span counts in
`days`) is a compile error.

| `dynamic.`     | Reads                                                                              |
| -------------- | ---------------------------------------------------------------------------------- |
| `today()`      | the current date, in the timezone of the server's context (UTC without one)        |
| `now()`        | the current instant, in UTC                                                        |
| `context(key)` | a key of the SERVER's own context — the user, the tenant, a date it holds          |
| `param(name)`  | a value the caller supplied for this call (`name` may be a path with dots)         |
| `period(…)`    | a range `[start, end)`: a name (`this_month`) or `{unit, last \| next}`; `between` |
| `field(name)`  | another field of the same row: a column against a column                           |

Dates move with `plus` and then snap with `start_of` (`day`, `week`, `month`, `quarter`, `year`):
a month end clamps (31 January plus a month is 28 February), a day across a clock change is still
a day, and everything is UTC except where a calendar boundary falls. A period is closed at its
start and open at its end, and `last`/`next` leave the current unit out unless `includeCurrent`.

A day belongs to a clock. `today()`, a named period and the start of one are days: over a date-time each
is that whole day on the timezone — `<=` counts what happened that night —, and `now()` over a day is the day it is there. A day written in the
filter (`"2026-03-07"`) is read the same way.

Rows in hand are narrowed the same way: `filtered(rows, filter, meta, { now, timeZone })` reads each
dynamic value once, on the clock it is given — with `meta`, which says whether a field holds days or
instants — and `resolve(filter, { now, timeZone, context }, meta)` is the step on its own, for what
a form hint or a test needs. What a client resolves stays on the client. `meta.resolvers` lists what the server reads, so a filter builder offers «Today» and
«This month» from what the backend says. What every value reads to is held to
`tests/criteria-resolution.json`, written by hand in the framework, so both engines agree.

## What it does not do

- It does not resolve values before sending: what a client resolves stays on the client. A
  request carries the nodes and the server reads them.
- It has no expression language: no arithmetic beyond `plus`, no code. A new kind of value is
  added to the engine first, then here.
