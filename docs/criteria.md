# A criteria: the read as one object

A **criteria** says everything a list asks for in one value: the filter (`selection`), the order,
the page, what to expand (`specification`), whether archived records count, and how to group.
`criteria<T>()` writes it with a typed builder; `plain(q)` is the JSON that travels and that
`sincpro_framework` validates as its `Criteria`.

## The problem: every screen invents its own query string

An accounting app lists posted invoices of the quarter for two partners, above zero, newest
first, fifty per page, with the partner's name and the lines that carry an analytic account.
Written as ad-hoc query parameters (`?state=posted&partner=p-acme,p-andes&min=0&sort=-date`),
each screen invents its own names, OR and NOT have no spelling, the nested lines need a second
endpoint, and a saved filter, a permission and a URL each carry a different shape of the same
question. The server then parses three dialects and validates none of them the same way.

## The engineering concept

- **Query Object** ([Fowler, PoEAA](https://martinfowler.com/eaaCatalog/queryObject.html)): a
  query is a value built by the caller and interpreted by whoever holds the data.
- **Specification** ([Evans & Fowler](https://martinfowler.com/apsupp/spec.pdf)): a predicate
  that composes with AND, OR and NOT and can be evaluated in memory or translated to SQL.
- **Abstract syntax tree**: the triple `["field", "op", value]` is read into
  `{field, operator, value}` nodes under `all`, `any` and `negate` before it leaves, so the wire
  carries a tree, never a string to parse.

## How the industry solves it, and the alternatives

| Approach                                                                         | How                                               | Trade-off                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------ |
| Ad-hoc query parameters                                                          | One name per filter, per endpoint                 | Quick; no OR/NOT, no nesting, one dialect per screen                     |
| [OData](https://www.odata.org/getting-started/basic-tutorial/) `$filter` strings | A filter language parsed on the server            | Expressive; a string grammar to escape, parse and secure                 |
| [JSON:API filtering](https://jsonapi.org/format/#fetching-filtering)             | `filter[...]` parameters                          | The format leaves the filter strategy to each server                     |
| Odoo domains                                                                     | Prefix-notation lists `['&', (f, op, v), …]`      | Compact; hard to read and to build by hand                               |
| Sincpro criteria                                                                 | One JSON tree, written with triples and a builder | Same object as the backend's `Criteria`; one law for filter, page, group |

## How Sincpro does it, and why

- **One object, the backend's own.** The fields and their names are `sincpro_framework`'s
  `Criteria`; the JSON Schema it publishes (`criteria.schema.json`) is copied here and a parity
  suite runs the same cases through both engines. The language is defined there first.
- **Triples to write, a tree to send.** A condition is written left to right and nothing is
  imported to write one; the builder turns it into the tree, so a saved reading, a URL and a
  queue message say the same thing.
- **Structure is three functions.** `selection.all`, `selection.any`, `selection.negate` hold the
  rule about the empty case: an empty `any` matches nothing, an empty `all` matches everything.
- **Typing is opt-in.** `criteria()` takes plain strings; `criteria<Invoice>()` checks every field
  name in the filter, the order, the grouping and the mask at compile time, and that each condition
  asks its field something it takes: `["state", "=", "psoted"]` does not compile.
- **The relation is expanded, the key is filtered.** `specification` expands `partner`; the filter
  names `partner_id`. A filter crosses a relation explicitly with `{through, selection}`.

```mermaid
flowchart LR
    W["criteria&lt;Invoice&gt;()<br/>.selection(triples)<br/>.order().limit()"] --> P["plain(q)<br/>JSON tree"]
    P --> Wire["REST ?criteria= · JSON-RPC params.criteria"]
    P --> Saved["pack(): a URL or a saved reading"]
    P --> Mem["fromRows: answered in memory"]
    Wire --> S["sincpro_framework Criteria<br/>validated, read in SQL"]
```

## Executable example

Posted invoices for two partners or above 1000, newest first, two per page. The triples become
the tree that travels, and the same object is answered over rows in hand:

```ts runnable
import assert from "node:assert/strict";

import { criteria, fromRows, plain, resource, selection } from "@sincpro/criteria";

type Invoice = {
  invoice_id: string;
  state: string;
  partner_id: string;
  amount_total: number;
  invoice_date: string;
};

const asked = criteria<Invoice>()
  .selection(
    ["state", "=", "posted"],
    selection.any(["partner_id", "in", ["p-acme", "p-andes"]], ["amount_total", ">", 1000]),
  )
  .order("-invoice_date")
  .limit(2);

assert.deepEqual(plain(asked), {
  selection: {
    all: [
      { field: "state", operator: "=", value: "posted" },
      {
        any: [
          { field: "partner_id", operator: "in", value: ["p-acme", "p-andes"] },
          { field: "amount_total", operator: ">", value: 1000 },
        ],
      },
    ],
  },
  order: [{ field: "invoice_date", descending: true }],
  pagination: { limit: 2 },
});

const invoices = resource(
  fromRows<Invoice>(
    [
      {
        invoice_id: "i1",
        state: "posted",
        partner_id: "p-acme",
        amount_total: 500,
        invoice_date: "2026-01-10",
      },
      {
        invoice_id: "i2",
        state: "posted",
        partner_id: "p-zeta",
        amount_total: 1500,
        invoice_date: "2026-02-10",
      },
      {
        invoice_id: "i3",
        state: "draft",
        partner_id: "p-acme",
        amount_total: 900,
        invoice_date: "2026-03-10",
      },
      {
        invoice_id: "i4",
        state: "posted",
        partner_id: "p-andes",
        amount_total: 200,
        invoice_date: "2026-03-11",
      },
    ],
    { identity: "invoice_id" },
  ),
);

const page = await invoices.page(asked);
assert.deepEqual(
  page.rows.map((invoice) => invoice.invoice_id),
  ["i4", "i2"],
);
assert.deepEqual(page.count, { value: 3, exact: true });
assert.ok(page.cursor, "a keyset cursor to the next page");
```

## Reference

<a id="the-accounting-model"></a>

### The accounting model the examples use

The examples below are the reads an accounting service actually publishes. `Invoice` and
`InvoiceLine` are two models, so they are two queries. Field names are the ones
entity's published contract names. A relation is expanded in `specification`; the filter names the
key (`partner_id`), never the relation (`partner`).

```ts
type Partner = { partner_id: string; name: string };
type AnalyticAccount = { analytic_account_id: string; code: string; name: string };

type InvoiceLine = {
  line_id: string;
  name: string;
  account_id: string;
  analytic_account_id: string | null;
  debit: number;
  credit: number;
  date: string;
  analytic_account?: AnalyticAccount;
};

type Invoice = {
  invoice_id: string;
  number: string;
  partner_id: string;
  journal_id: string;
  state: "draft" | "posted" | "cancelled";
  move_type: "out_invoice" | "out_refund" | "in_invoice";
  invoice_date: string;
  amount_total: number;
  currency: string;
  partner?: Partner;
  lines?: InvoiceLine[];
};
```

### Invoices, with the partner and the lines

Posted customer invoices of the quarter, for two partners or the sales journal, above zero,
whose number is not a draft. Each row comes back with the partner's name and the lines that
carry an analytic account — twenty lines per invoice, each line with its analytic account's
code and name.

`plain()` of this is the `criteria` the framework validates. A condition is a triple. Several
arguments are ANDed. `selection.any` and `selection.negate` are OR and NOT. `.order("-invoice_date")`
is written with a minus and travels as `{ field, descending: true }`.

```ts
import { criteria, plain, selection } from "@sincpro/criteria";

const postedSales = criteria<Invoice>()
  .selection(
    ["move_type", "=", "out_invoice"],
    ["state", "=", "posted"],
    ["invoice_date", "between", ["2026-01-01", "2026-03-31"]],
    ["amount_total", ">", 0],
    selection.any(["partner_id", "in", ["p-acme", "p-andes"]], ["journal_id", "=", "sale"]),
    selection.negate(["number", "like", "DRAFT"]),
  )
  .order("-invoice_date", "number")
  .limit(50)
  .counting("exact")
  .specification({
    number: {},
    invoice_date: {},
    amount_total: {},
    currency: {},
    partner: plain(criteria<Partner>().specification({ name: {} })),
    lines: plain(
      criteria<InvoiceLine>()
        .selection(["analytic_account_id", "is null", false]) // false → IS NOT NULL
        .order("date")
        .limit(20)
        .specification({
          name: {},
          debit: {},
          credit: {},
          analytic_account: plain(
            criteria<AnalyticAccount>().specification({ code: {}, name: {} }),
          ),
        }),
    ),
  });
```

The lines are a criteria of their own, nested inside the invoice's. The framework resolves
that node with the same machinery it used for the page: filter, order, page, and what to
bring. `["analytic_account_id", "is null", false]` keeps the lines that have an analytic
account. `["analytic_account_id", "is null", true]` would be the ones that do not.

### A filter that reads left to right

A condition is written as a triple — field, operator, value — and nothing is imported to
write one. The editor offers the fields at the first position and the operators at the second,
and a typo is a compile error naming the field you meant.

```ts
import { selection } from "@sincpro/criteria";

.selection(
  ["encoding", "=", "utf-8"],
  ["row_count", ">", 1000],
  selection.any(["tags", "contains", "raw"], ["producer_id", "is null", true]),
  selection.negate(["name", "like", "draft"]),
)
```

Arguments are ANDed. Structure is three functions under one name — `selection.all`, `selection.any`,
`selection.negate` — and they are functions because they hold the rule about what is empty: **an
`any` with no parts matches nothing and an `all` with no parts matches everything**, so a row
of chips that are all switched off has to disappear rather than turn into its opposite.

A criteria that carries one all the same is read without it: an `any` or an `all` of nothing is no
filter.

The operators are the symbols the model definition publishes in `ops`, so what a filter widget
reads and what you write are the same vocabulary — there is no table translating `gt` to `>`
anywhere.

Text is searched two ways, both ignoring case and accents: `like` contains the value anywhere,
and `starts with` is a prefix — `["code", "starts with", "1.2.3"]` finds `1.2.30`, not
`1.2.1.2.3`, and `["name", "like", "impresion"]` finds `Impresión`. In either, `%` and `_` are
the text itself, never wildcards: `50%` finds `Descuento 50% off` and nothing that merely starts
with `50`. `fold` (from `@sincpro/criteria/engine`) is that reading of a text, for a platform
that stores a key to search by.

**A filter crosses a relation** with `{through, selection}`: it holds when some record the
relation holds — several, one or none — answers the selection, written over that record's own
fields. A sale with a line of more than ten units:

```ts
criteria<Sale>().selection({
  through: "lines",
  selection: { field: "qty", operator: ">", value: 10 },
});
```

The server crosses it with a correlated `EXISTS`; `matches` and `filtered` answer it over the
records in hand. A relation the definition does not mark `navigable` is dropped
(`not_navigable`), as the server does.

**The triple never travels.** It is read into `{field, operator, value}` before it leaves, so
the wire and a saved reading keep saying the same thing. `q.value` is
that plain object; it goes in a URL, a POST body or a queue message unchanged.

<a id="how-a-value-is-read"></a>

### How a value is read

A value is read by the type of its field, so a filter asks the same whoever wrote it: a program with
its numbers and dates, a URL that holds only text, or a form that sends an empty box as `null`.

| Written                                           | Asks                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| `["amount", ">", "9.5"]`, a decimal               | a number, digit by digit: `"10.00"` is more, and equal to `"10.0"`    |
| `["row_count", ">", "7"]`                         | the number 7                                                          |
| `["sent_at", ">=", "2026-03-07"]`, a date-time    | since that day started, on the clock of whoever asks                  |
| `["sent_at", "<=", "2026-03-07"]`                 | until that day is over: what happened that night counts               |
| `["sent_at", "<=", "2026-03-07T15:00:00"]`        | until that moment                                                     |
| `["sent_at", ">", "2026-03-07T12:00:00"]`         | noon in UTC, when no zone is written                                  |
| `["due", "=", "2026-03-07T02:00:00Z"]`, a day     | the day it was then, on the clock of whoever asks                     |
| `["note", "=", null]` · `["note", "!=", null]`    | the records without a note · the ones with one                        |
| `["floor", "not in", [null, 1]]`                  | the floors that are not 1: `null` is no member of a list              |
| `["floor", "in", []]` · `["floor", "not in", []]` | nobody · everybody                                                    |
| `["row_count", "=", "seven"]`                     | nothing a number can be: dropped (`bad_value`), and the page tells it |

**Whoever asks has a clock**: the `timezone` of the server's context, or the `clock` that
[`fromRows`](sources.md) is given; UTC without one. A day over a date-time is the whole of
it there, alone or in a `between`, written or [dynamic](dynamic-values.md); a value that says a time is
that moment. A day over a day is that day
everywhere, and a moment over a day is the day it writes when nobody said a clock. A text is compared
as it is written, even when it writes a date.

### Archived records: «Active / Archived / All»

A list of an archivable entity brings its live records unless it is asked otherwise; a read by
identity finds an archived record whatever it says. One option, not conditions on a column:

```ts
criteria<Customer>(); //                       the live ones — the engine's default
criteria<Customer>().archived("only"); //      the archived ones: a trash
criteria<Customer>().archived("included"); //  both: «All»
```

`ARCHIVED` lists the options for a selector. Left unset, a selection that names `archived_at`
decides — the ones archived this month — and an entity that cannot be archived ignores it. Each
node of a `specification` carries its own, for a to-many relation's archived records. The rule
lives in the framework:
[archive selection](https://github.com/Sincpro-SRL/sincpro_framework/blob/main/docs/core/persistence/access.md#archive-selection)
in sincpro_framework.

### Typing is opt-in

`criteria()` asks nothing of a caller that has no generated type yet: field names are plain
strings. `criteria<Dataset>()` checks every field name in the filter, the ordering, the
grouping levels and the mask — and `having` offers the numbers this very criteria folds,
because the builder remembers what `measures` declared:

```ts
criteria<Dataset>()
  .groupBy("encoding")
  .measures({ rows: measure.sum("row_count") })
  .whereMeasures(["rows", ">", 1000]) // "rows" and "count" are offered; anything else is an error
  .orderGroups("-rows");
```

The two mix freely — a resource over `Dataset` takes a typed criteria and an untyped one
alike, which is what makes a saved reading easy to pick back up.

Of a condition the three parts are checked, and the editor offers each one: the fields there are,
and then the values that field has.

```ts
type Invoice = { state: "draft" | "posted"; amount_total: number };

criteria<Invoice>().selection(["state", "in", ["draft", "posted"]]);
criteria<Invoice>().selection(["state", "=", "psoted"]); // refused: it is "draft" or "posted"
criteria<Invoice>().selection(["amount_total", ">", "many"]); // refused: a number
criteria<Invoice>().selection(["amount_total", "like", 10]); // refused: only a text is searched so
```

| What the field holds                    | What it is compared with                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| A closed set of texts, or an enum       | One of them                                                                  |
| Any other text                          | A text, or a number: a decimal travels as text. `like` and `starts with` too |
| A number                                | A number                                                                     |
| A `Date`                                | A `Date`, or its text                                                        |
| A boolean                               | `true` or `false`, and it has no order: no `>`, no `between`                 |
| A list of any of those                  | `contains` takes one of its values; `=` the whole list                       |
| A record, several, or what nobody typed | Anything: only the [model](model-definition.md) that publishes it says       |

Every field also takes a [dynamic value](dynamic-values.md), and `null` in `=`, in `!=` and inside
a list.

Two things are not checked. The object that travels, `{ field, operator, value }`, is data and not
something written by hand: `validate` drops what the model cannot answer. And a template over any
record, `<T extends { state: string }>`, names the fields all of them have, without knowing yet
whether that state is any text or one of two.

A measure needs no type of its own: `measure.sum("row_count")` says which field it adds up, and is
checked against the record of whatever takes it — a criteria, or a component handed the rows and
the measures together. A condition put together apart is told its record:
`selection.any<Dataset>(…)`.

## What it does not do

- It does not send anything: a criteria is a value. Where it goes is a [source](sources.md).
- It does not define the grammar. `sincpro_framework` does; a change lands there first and is
  copied here with `make sync-parity`.
- It does not filter by a relation's name: the filter names the key (`partner_id`) or crosses
  with `{through, selection}`; `specification` only says what to bring.
