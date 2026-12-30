# Grouping: buckets, measures and pivots

A criteria groups with five verbs: `.groupBy(…)` splits the rows level by level, `.measures({…})`
names the numbers each bucket answers, `.whereMeasures(…)` filters the buckets, and
`.orderGroups(…)` / `.limitGroups(n)` order and page them. Every bucket carries **the criteria
that opens it**, so drilling into a group is a read the client never rebuilds. `pivot` crosses
two axes.

## The problem: a report that is a longer list

The finance team wants invoice lines of the quarter by analytic account and month, with debit and
credit, accounts with no debit left out, the twelve largest first. Downloading every line and
summing in the browser moves the whole table and pages nothing. A dedicated endpoint per report
multiplies routes. Opening one bucket means rebuilding its filter by hand, and a grained month
(`2026-01`) or a path through a relation (`customer.country`) is easy to rebuild wrong.

## The engineering concept

- **Aggregation** with SQL's `GROUP BY` and `HAVING`: rows fold into groups, and a filter over
  the folded numbers applies after grouping.
- **OLAP drill-down and pivot tables**: a level is opened into the next, and two axes cross into
  cells with margins.
- **Ordered-set aggregates** ([PostgreSQL](https://www.postgresql.org/docs/current/functions-aggregate.html)):
  `percentile_cont` interpolates a value at a fraction, which is how a median is computed.

## How the industry solves it, and the alternatives

| Approach                         | How                                                               | Trade-off                                                               |
| -------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Sum in the client                | Download rows, fold in JS                                         | Any arithmetic; moves the table, pages nothing                          |
| One endpoint per report          | Hand-written SQL per screen                                       | Fast; a route and a filter dialect per report                           |
| Odoo `read_group`                | Group-by fields and aggregates on the ORM                         | Integrated; grouping and its drill-down live in the ORM's own API       |
| Sincpro grouping in the criteria | `grouping` inside the same criteria, buckets carry their criteria | One read grammar for rows and groups; the same law on client and server |

## How Sincpro does it, and why

- **Each verb says what it is about.** `.order` and `.limit` are about the rows (which rows each
  bucket shows first); `.orderGroups`, `.limitGroups` and `.offsetGroups` are about the groups. A
  group has no cursor: it is a number over many rows, so the next page of groups is an offset.
- **A closed list of measures**, because the name reaches SQL: `sum`, `avg`, `min`, `max`,
  `count`, `countDistinct`, `percentile`, `median`, `boolAnd`, `boolOr`. Anything else is refused
  before a statement exists. A `Money` field lists no aggregates: a sum would add currencies.
- **A bucket opens itself.** `bucket.criteria` selects its rows, including a grained month (a
  range), the group with no value (`= null`) and a path (`through`). A group of a date **part**
  («every March») is not a condition on the date, so it says `openable: false`.
- **What cannot be split by is refused, never left out.** A list, a translation, an embedded value
  or a month cut out of a number: a grouping that lost a level would answer another question.
- **One statement per level**, the first level paged, the levels below whole for the groups on
  it. `fill: true` lists the values a level can take with a count of 0, so a chart has no holes.

```mermaid
flowchart TB
    Q["criteria.groupBy(account, date:month)<br/>.measures({debit: sum})<br/>.whereMeasures(debit > 0)<br/>.orderGroups(-debit).limitGroups(12)"] --> Src["source.group"]
    Src --> B1["bucket a-ops · debit 1500<br/>criteria: account = a-ops"]
    Src --> B2["bucket a-rnd · debit 300"]
    B1 --> M1["2026-01 · debit 100"]
    B1 --> M2["2026-02 · debit 50"]
    B1 -->|"tree.open(bucket)"| Rows["a reading of its rows"]
```

## Executable example

Lines grouped by analytic account and month, largest debit first; the second bucket is opened as
a reading of its own rows:

```ts runnable
import assert from "node:assert/strict";

import { criteria, fromRows, measure, resource } from "@sincpro/criteria";

type Line = { line_id: string; account: string; date: string; debit: number };

const lines = resource(
  fromRows<Line>(
    [
      { line_id: "l1", account: "a-ops", date: "2026-01-05", debit: 100 },
      { line_id: "l2", account: "a-ops", date: "2026-02-05", debit: 50 },
      { line_id: "l3", account: "a-rnd", date: "2026-01-20", debit: 300 },
    ],
    { identity: "line_id" },
  ),
);

const report = await lines.groups(
  criteria<Line>()
    .groupBy("account", { field: "date", grain: "month" })
    .measures({ debit: measure.sum("debit") })
    .orderGroups("-debit"),
);
assert.deepEqual(
  report.rows.map((bucket) => [bucket.value, bucket.measures?.debit]),
  [
    ["a-rnd", 300],
    ["a-ops", 150],
  ],
);
assert.deepEqual(
  report.rows[1]?.groups?.map((month) => [month.value, month.measures?.debit]),
  [
    ["2026-01", 100],
    ["2026-02", 50],
  ],
);

const tree = lines.group(
  criteria<Line>()
    .groupBy("account")
    .measures({ debit: measure.sum("debit") })
    .orderGroups("-debit"),
);
await tree.load();
const opsLines = tree.open(tree.buckets[1]!);
await opsLines.load();
assert.deepEqual(opsLines.rows.map((line) => line.line_id).sort(), ["l1", "l2"]);
```

## Reference

### Analytic accounting

A report is a grouping, not a longer list. Invoice lines of the quarter that have an analytic
account, split by that account and then by month, with the debit and the credit of each
bucket. Buckets whose debit is zero are left out. The first twelve accounts, largest debit
first.

```ts
import { criteria, measure } from "@sincpro/criteria";

const byAnalytic = criteria<InvoiceLine>()
  .selection(
    ["date", "between", ["2026-01-01", "2026-03-31"]],
    ["analytic_account_id", "is null", false],
  )
  .groupBy("analytic_account_id", { field: "date", grain: "month" })
  .measures({
    debit: measure.sum("debit"),
    credit: measure.sum("credit"),
  })
  .whereMeasures(["debit", ">", 0])
  .orderGroups("-debit")
  .limitGroups(12);
```

`.limit(n)` pages the rows inside a bucket. `.limitGroups(n)` pages the buckets. A group has
no cursor: it is a number over many rows, so the next page of accounts is an offset, and
`limitGroups` is what asks for it.

The balance is not a third measure. `debit` and `credit` are what the engine folds; the
balance is arithmetic over buckets already in hand, in `@sincpro/criteria/analysis`, with no
second round trip:

```ts
import { derive } from "@sincpro/criteria/analysis";

const shown = derive(buckets, {
  balance: (bucket) => Number(bucket.measures?.debit) - Number(bucket.measures?.credit),
});
```

On the wire the grouping is one object. `selection` filters the lines; `where_measures`
filters the buckets. `.selection()` is how a criteria is written, and what it sets is `selection`:

```json
{
  "grouping": {
    "group_by": [{ "field": "analytic_account_id" }, { "field": "date", "grain": "month" }],
    "measures": {
      "debit": { "function": "sum", "field": "debit" },
      "credit": { "function": "sum", "field": "credit" }
    },
    "where_measures": { "field": "debit", "operator": ">", "value": 0 },
    "order": [{ "field": "debit", "descending": true }],
    "pagination": { "limit": 12 }
  }
}
```

Opening one account is not a new filter. The bucket carries the criteria that produced it;
send that criteria back as the next read.

### The verbs, the measures and drill-down

Five verbs, and each one says which of the two things it is about — the rows, or the groups
the rows made:

| Verb                                        | What it is about                                                   |
| ------------------------------------------- | ------------------------------------------------------------------ |
| `.order(…)`, `.limit(n)`                    | the ROWS; grouping, they decide which rows each bucket shows first |
| `.groupBy(…)`                               | how the set is split, one level at a time                          |
| `.measures({ name: measure.sum("field") })` | the numbers every bucket answers, each under a name of yours       |
| `.whereMeasures(…)`                         | filters the GROUPS by those numbers, plus `count`                  |
| `.orderGroups(…)`, `.limitGroups(n)`        | the order and the page of the GROUPS                               |

The measures are a closed list, because the name reaches SQL: anything outside it is refused
before a statement exists.

|                                                             |                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `measure.sum` `avg` `min` `max`                             | over the values that are there; an empty one is left out, not counted as zero                                                                                                                                                               |
| `measure.count(field)`                                      | how many rows hold a value in it — every bucket answers `count` for its rows without being asked                                                                                                                                            |
| `measure.countDistinct(field)`                              | how many DIFFERENT values — "how many customers", not how many rows                                                                                                                                                                         |
| `measure.percentile(field, 0.95)` · `measure.median(field)` | the value at a fraction of the sorted ones, interpolating; a median is the 0.5 one and takes no argument. **Not every engine computes it**: SQLite has none, and the repository refuses it by name instead of letting it reach the database |
| `measure.boolAnd(field)` · `measure.boolOr(field)`          | whether every / any row of the group holds `true`; a boolean field only                                                                                                                                                                     |

What is open is where the rows come from, what each model publishes it can be asked, and
everything worked out from the answer — see [analysis](analysis.md).

One statement per level, and every bucket carries **the criteria that opens it** — no client
rebuilds a filter it did not write:

```ts
const tree = datasets.group(
  criteria<Dataset>()
    .groupBy("encoding")
    .measures({ rows: measure.sum("row_count") })
    .whereMeasures(["count", ">", 10]),
);
await tree.load();

const rows = tree.open(tree.buckets[0]); // the bucket's rows, as a reading
const months = tree.drill(tree.buckets[0], ["registered_at", "month"]);
```

A level may name a path of to-one relations (`customer.country`, `customer.name`). The bucket's
`value` is the other record's key, and `display` is that record's name in the call's language.
`display: null` beside a real value means the caller may not read the record or its display
field: the group is counted and openable, and it has no name. Open it with `bucket.criteria`.
A path crosses with `through`; the rows the path never reaches are
`not(through(customer, country is not null))`, not `country = null`. Rebuilding `{field, value}`
selects different rows. A memory store holds no relations, so grouping by a path or a relation
throws and the database adapter is what answers it. A measure is checked against the field's
`aggregates` when the model lists them: a `Money` lists none, because a sum would add across
currencies.

A grained level is labelled the way the engine labels it — `"2026-01"` — and opens on a range,
because the rows hold instants and the label holds a month. With an explicit page on the
criteria, every bucket also carries the `ids` and `cursor` of its own first page.

`pivot` crosses two axes and folds the cells, with margins folded from the rows rather than
added up from the cells: an average of averages is not an average.

#### The part of a date, and the groups with no rows

A grain CUTS a date into ranges (`["registered_at", "month"]` is `2026-03`); a **part** extracts a
number from it, so every March groups together whatever the year:

```ts
criteria<Dataset>().groupBy({ field: "registered_at", part: "month" }); // 1 … 12
```

`part` is `year`, `quarter`, `month`, `iso_week`, `day_of_week` (Monday is 1), `day_of_month` or
`hour`. A date-time is cut on the caller's timezone when the engine is given one
(`America/La_Paz`: an order at 02:00 UTC on 1 December is November); with none, the cut is UTC.
A calendar date (`2026-12-01`) is the same day in every zone and is never moved, nor is a text that
starts with one: it is cut by the date it writes, whatever zone it says, and its month opens on the
texts that start with it.
A date-time with no value is the empty group (`value: null`), last when the groups rise and first
when they fall. A level takes a grain or a part, not both. **A group of a part cannot be
opened**: «every March» is not a condition on the date, so its bucket says `openable: false` and
carries its parent's `criteria`, and asking for a page of ids per group over one is refused.

A group that happens to be empty is absent from a grouping, and a chart with a hole in its axis
lies. `fill: true` lists every value the level can take, with a count of 0:

```ts
criteria<Bill>().groupBy({ field: "state", fill: true }); // every choice of the enum
criteria<Bill>().groupBy({ field: "registered_at", part: "month", fill: true }); // 1 … 12
```

It fills the choices of an enum, both values of a boolean, every number of a part, and the grains
of a date range **that the filter bounds at both ends** — an axis with no ends has no «every».
An empty group's `count` is 0, its counts are 0 and every other fold is `null`. It cannot be
combined with `whereMeasures` or a page of groups. `meta.fields[x].groupable` and `.aggregates`
say what a field takes, and `computed` marks a field the server computes — read-only, and grouped
and filtered like a column.

#### The two orders and the two pages

A criteria carries **two of each**, and the nesting says which is which:

|               | the rows                        | the groups              |
| ------------- | ------------------------------- | ----------------------- |
| how many      | `.limit(n)`                     | `.limitGroups(n)`       |
| from where    | `.cursor(token)` · `.offset(n)` | `.offsetGroups(n)`      |
| in what order | `.order("-registered_at")`      | `.orderGroups("-rows")` |

With no order asked the groups come by their own value: a **choice where the model declares it**
(`meta.fields[x].choices` — `open`, `paid`, `cancelled`), a number as a number, a text as a text, and
the empty group last. The axes of a pivot do the same.

Grouping, the rows' order and page decide **which rows each bucket of the deepest level
shows first** — its `ids` and its own `cursor`; a bucket above another shows the groups below
it, not rows. The groups have no cursor on purpose: a cursor names a row, and a group is a
number over many rows, so ordering by a measure leaves nothing to resume past.

A criteria that groups may bring its records too, in the same answer: with a page asked, the first
rows of every group of the deepest level, as many of each as `.limit(n)` says and one group after
another. They are the rows of the groups that are answered: the ones a page of groups leaves out, or a
`whereMeasures` at any level, take theirs with them. `count` is how many came, and there is no cursor,
because each group goes on by its own.

The page of groups cuts the **first level only**: the levels below come whole for the groups on
it, and a level below is paged by opening a group — `bucket.criteria` grouped by that level,
where it is the first. The answer says how many groups the first level makes in all
(`groupsCount`, `groups_count` on the wire), which is what «more groups» is offered by.
`.orderGroups` takes a level, a measure or `count` — anything else is refused — and a level's
field orders that level only; whatever is left tied falls by the groups' own value, so a page
of groups is the same page every time.

## What it does not do

- It does not compute derived numbers (a balance, a share, a running total): those are arithmetic
  over buckets in hand, in [analysis](analysis.md).
- It does not page the levels below the first: a level below is paged by opening a group.
- A memory store holds no relations: grouping by a path or a relation over `fromRows` throws, and
  the database adapter answers it.
