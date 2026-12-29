# Analysis: what is worked out from the answer

`@sincpro/criteria/analysis` turns buckets already in hand into what a report shows: `derive` adds
numbers computed from the measures (`percentOfTotal`, `cumulative`, `changeFromPrevious`, `rank`
or any function), `asSeries` / `asStackedSeries` / `asTable` give a chart or a table its shape,
and `fillGaps` puts back the periods that answered nothing.

## The problem: a balance that is not a measure

The analytic report has debit and credit per account. The controller wants the balance, each
account's share of the total and a running total, plotted by month with the empty months shown.
Asking the server for a «balance measure» adds arithmetic to SQL that needs no data, a round trip
per change of formula, and a permission check for a subtraction. A month with no lines is not a
group at all, so the chart draws February next to April.

## The engineering concept

- **Derived measures / table calculations**: values computed over the result set, not the rows,
  as BI tools compute running totals and percent of total after aggregation.
- **Window functions** in SQL (`SUM(...) OVER (ORDER BY ...)`): a running total and a rank are
  computed over ordered results.
- **Series and categories**: a chart's data model is categories on one axis and one array of
  values per series; a grouping already has that shape.

## How the industry solves it, and the alternatives

| Approach                    | How                                 | Trade-off                                                      |
| --------------------------- | ----------------------------------- | -------------------------------------------------------------- |
| More measures on the server | SQL expressions per formula         | One source of truth; a round trip and a SQL change per formula |
| Chart-library transforms    | Each library's own data pipeline    | Close to the chart; tied to one library                        |
| Spreadsheet export          | Users compute it themselves         | Flexible; outside the application                              |
| Sincpro `analysis`          | Pure functions over buckets in hand | No engine, no round trip; plain data any chart takes           |

## How Sincpro does it, and why

- **A measure is folded by whoever answered; a derived number is arithmetic.** The measures are a
  closed list because their names reach SQL; `derive` is open because it never leaves the client.
- **Plain data out.** `asSeries` answers `{ categories, series }`; `asTable` turns a pivot into a
  rectangle with margins and the grand total. Nothing imports a chart library: ECharts, Recharts,
  Vega or a `<table>` take the result.
- **Only the caller knows the range.** `fillGaps(buckets, { grain, from, to })` adds the empty
  periods with a count of 0, because the server cannot know which months the screen meant. When
  the filter bounds the date at both ends, `fill: true` asks the server for the same.
- **Totals are added digit by digit.** `cumulative` and `percentOfTotal` add amounts as the decimals
  they are: `0.1` and `0.2` run to `0.3`.

```mermaid
flowchart LR
    G["buckets from resource.groups(q)"] --> D["derive: share, running, balance"]
    D --> S["asSeries · asStackedSeries"]
    G --> F["fillGaps(grain, from, to)"]
    F --> S
    S --> Chart["ECharts · Recharts · Vega · table"]
```

## Executable example

Two buckets get a share of the total and a running total, then become a chart's series:

```ts runnable
import assert from "node:assert/strict";

import { criteria, fromRows, measure, resource } from "@sincpro/criteria";
import { asSeries, cumulative, derive, percentOfTotal } from "@sincpro/criteria/analysis";

type Invoice = { invoice_id: string; state: string; total: number };

const invoices = resource(
  fromRows<Invoice>(
    [
      { invoice_id: "i1", state: "posted", total: 300 },
      { invoice_id: "i2", state: "posted", total: 450 },
      { invoice_id: "i3", state: "draft", total: 250 },
    ],
    { identity: "invoice_id" },
  ),
);

const byState = await invoices.groups(
  criteria<Invoice>()
    .groupBy("state")
    .measures({ total: measure.sum("total") })
    .orderGroups("-total"),
);

const shown = derive(byState.rows, {
  share: percentOfTotal("total"),
  running: cumulative("total"),
});
assert.deepEqual(
  shown.map((bucket) => bucket.measures),
  [
    { total: 750, share: 0.75, running: 750 },
    { total: 250, share: 0.25, running: 1000 },
  ],
);

assert.deepEqual(asSeries(byState.rows, { measures: ["total"] }), {
  categories: ["posted", "draft"],
  series: [{ name: "total", values: [750, 250] }],
});
```

## Reference

### What is worked out from the answer

A measure is computed by whoever answered the reading. **A derived number is not a measure**:
it is arithmetic over the groups already in hand, and it needs no engine, no round trip and no
permission. That is `@sincpro/criteria/analysis`, and unlike the measures it is open:

```ts
import {
  asSeries,
  cumulative,
  derive,
  fillGaps,
  percentOfTotal,
} from "@sincpro/criteria/analysis";

const shown = derive(tree.buckets, {
  share: percentOfTotal("total"),
  running: cumulative("total"),
  margin: (bucket) => Number(bucket.measures?.income) - Number(bucket.measures?.cost),
});
```

For a chart, the groups already **are** its shape — the bucket values are the categories and
the measures are the series:

```ts
asSeries(byMonth, { measures: ["total"] });
// {categories: ["2026-01", "2026-02"], series: [{name: "total", values: [65000, 30000]}]}

asStackedSeries(byRegionThenRep, { measure: "total" }); // one series per inner group
asTable(pivot); // the pivot as a rectangle: every crossing present, margins and grand total
```

And a month that answered nothing is not a group, it is an absence — only the caller knows the
range it asked about, so only the caller can put it back:

```ts
fillGaps(byMonth, { grain: "month", from, to }); // the empty months, with count 0
```

Both ends are included, whatever day of the month they are. Every group that answered stays, the ones
outside the range and the one with no date (last) too. An empty month says `openable: false`: there
is nothing in it to open.

Nothing here imports a chart library: what comes out is plain data that ECharts, Recharts,
Vega or a `<table>` all take.

## What it does not do

- It does not fetch: every function takes buckets or a pivot already answered.
- It does not draw: the output is plain data for the chart library the application already uses.
