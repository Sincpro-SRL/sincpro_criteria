# Merging and saving criteria

`merge(a, b)` crosses two criteria under one total law: the filters are ANDed, the masks are
intersected, the more specific order and page win, and the cursor is never carried over.
`forSaving`, `pack` and `unpack` keep a criteria as a value — in a URL, in `localStorage`, in a
table of saved readings — and bring it back to run, to build on, or to merge again.

## The problem: a permission, a saved view and a search box disagree

A sales manager opens the saved view «Large accounts», types `asset` in the search box, and may
only see accounts of the north region or their own. Three criteria describe the same rows. If
each screen combines them by hand, one forgets the permission when the saved view has a filter of
its own, another lets the typed text replace the saved order, and a cursor copied from yesterday's
page resumes in the middle of a different ordering.

## The engineering concept

- **Composition of specifications** ([Evans & Fowler](https://martinfowler.com/apsupp/spec.pdf)):
  two predicates combine with AND into one predicate.
- **Restrictive policies**: row-level security combines restrictive policies with AND, so a rule
  can only narrow, as [PostgreSQL's row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
  does for `AS RESTRICTIVE`.
- **Value Object** ([Fowler](https://martinfowler.com/bliki/ValueObject.html)): a saved reading
  is the criteria itself, compared and stored by value.

## How the industry solves it, and the alternatives

| Approach                                           | How                                                                 | Trade-off                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------ |
| Combine by hand in each screen                     | String or object concatenation                                      | Each screen picks its own law; permissions leak              |
| Server-only permissions                            | The server ANDs its rule into every read                            | Safe; the client cannot preview or explain the combined read |
| Saved searches as opaque ids (JQL, Odoo favorites) | The server stores the query                                         | Shareable; a second store and an id to resolve               |
| Sincpro `merge` and `forSaving`                    | One total law over the whole criteria; a saved reading is the value | Same law on client and server; a URL holds the whole reading |

## How Sincpro does it, and why

- **The law is total**, so two criteria never disagree quietly: `selection` is AND,
  `specification` is an intersection (a mask only takes away, which makes it safe as a
  permission), `order`, `pagination` and `grouping` are replaced by the more specific side,
  `count` is never silenced, and `archived` stays with the side that said it.
- **The cursor never travels.** It names one row under one ordering over one filter; `merge` and
  `forSaving` drop it.
- **A saved reading is the criteria.** `pack` writes it as base64url JSON for a URL or a store;
  `unpack` reads it back; `criteria<T>(saved)` keeps building over it.

```mermaid
flowchart LR
    Perm["permission<br/>region = north OR owner = me"] --> M["merge"]
    Saved["saved view<br/>unpack(stored)"] --> M
    Typed["search box<br/>kind = asset"] --> M
    M --> Asked["one criteria:<br/>AND of the three filters,<br/>most specific order, no cursor"]
    Asked --> Read["resource.read(asked)"]
```

## Executable example

A permission and what the user typed merge into one read the user cannot widen, and a reading is
saved without its cursor and read back:

```ts runnable
import assert from "node:assert/strict";

import { criteria, forSaving, merge, pack, plain, unpack } from "@sincpro/criteria";

type Account = { account_id: string; region: string; kind: string; balance: number };

const permission = criteria<Account>().selection(["region", "=", "north"]);
const typed = criteria<Account>().selection(["kind", "=", "asset"]).order("-balance");

assert.deepEqual(merge<Account>(plain(permission), plain(typed)), {
  selection: {
    all: [
      { field: "region", operator: "=", value: "north" },
      { field: "kind", operator: "=", value: "asset" },
    ],
  },
  order: [{ field: "balance", descending: true }],
});

const resumed = plain(typed.limit(20).cursor("eyJrIjpbMTAwXX0"));
assert.ok(resumed.pagination?.strategy, "the page resumes from a cursor");
const stored = pack(forSaving(resumed));
const saved = unpack(stored);

assert.deepEqual(saved.pagination, { limit: 20 }, "a saved reading keeps no cursor");
assert.deepEqual(plain(criteria<Account>(saved).selection(["balance", ">", 0])).selection, {
  all: [
    { field: "kind", operator: "=", value: "asset" },
    { field: "balance", operator: ">", value: 0 },
  ],
});
```

## Reference

### The law for merging two of them

A saved reading, what the user typed and what a permission imposes are three criteria over the
same rows. `merge` is total, so they never disagree quietly:

| Part                              | Law                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| `selection`                       | AND — both restrictions hold                                                          |
| `specification`                   | intersection — a mask can only take away, which is what makes it safe as a permission |
| `order`, `pagination`, `grouping` | the more specific one replaces                                                        |
| `count`                           | the more specific one replaces, and silence never overrules one that was asked for    |
| `archived`                        | the side that said it holds it — a scope's `archived` is never widened                |
| the cursor                        | **never carried over** — it belongs to one ordering over one filter                   |

A permission the server hands out, and a filter the user typed, in the shape they actually
take — `selection.any`/`selection.negate` included — merged into the one criteria that goes out:

```ts
// The server's rule — the user never sees or edits this.
const permission = criteria<Account>().selection(
  selection.any(["region", "=", "north"], ["owner", "=", currentUser]),
);

// What the user typed into a search box.
const typed = criteria<Account>().selection(
  ["kind", "=", "asset"],
  selection.negate(["region", "=", "south"]),
);

const asked = merge(plain(permission), plain(typed));
// { selection: { all: [
//   { any: [{ field: "region", operator: "=", value: "north" }, { field: "owner", operator: "=", value: "ana" }] },
//   { field: "kind", operator: "=", value: "asset" },
//   { negate: { field: "region", operator: "=", value: "south" } },
// ] } }
```

`asked` is what actually goes to `read()` — the user's filter narrows the permission, it can
never widen past it, because `merge`'s law for `selection` is always AND.

### A saved reading

A criteria is a value, so saving what somebody filtered and grouped is saving one thing:

```ts
localStorage.setItem("my-reading", pack(forSaving(reading.criteria)));

const saved = unpack(localStorage.getItem("my-reading")!);

await datasets.page(saved); // run it
criteria<Dataset>(saved).selection(["row_count", ">", 1000]); // go on building over it
merge(saved, whatTheScreenAlwaysAdds); // cross it, under the law
conditionsOf(saved.selection).map((one) => explainFilter(one, { meta })); // draw its chips
```

`forSaving` drops the cursor: it names a row under one ordering over one filter and does not
outlive either, so it has no business in something that is kept.

## What it does not do

- It does not enforce permissions. The server applies its own rules; `merge` lets a client
  build and show the same combined read.
- It does not store saved readings. Where `pack(...)` is kept — a URL, `localStorage`, a table —
  is the application's choice.
