# A reading: the list a screen holds

A **reading** is the state of one list over time: `resource.read(q)` loads the first page, `more()`
follows the cursor, `refine(q)` starts over with a new filter, `reload()` reads again, and
`follow()` keeps it current when the source can say the rows changed. It is headless: anything
can `subscribe` to it, and `snapshot()` stays the same object until something changes.

## The problem: the races every search box loses

A user types `acm` in a customer search, then `acme`. The answer for `acm` arrives last and
replaces the right one. Scrolling fires `more()` twice and loads page two twice. The filter
changes while a page is in flight and the old cursor is appended to the new filter's rows. A
link opened tomorrow resumes from a cursor the server no longer accepts, and the list shows an
error instead of starting over.

## The engineering concept

- **Keyset pagination** ([Use The Index, Luke](https://use-the-index-luke.com/no-offset)): the
  next page starts after the last row seen, so a cursor is tied to one ordering over one filter.
- **Cancellation** with [`AbortController`](https://developer.mozilla.org/en-US/docs/Web/API/AbortController):
  a request that is no longer wanted is aborted, and its answer is ignored if it still arrives.
- **External store**: a framework-free object with `subscribe` and an immutable `snapshot`, the
  contract React's [`useSyncExternalStore`](https://react.dev/reference/react/useSyncExternalStore)
  reads.

## How the industry solves it, and the alternatives

| Approach                                             | How                                                      | Trade-off                                                             |
| ---------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------- |
| State in each component                              | `useState` + `useEffect` per list                        | Simple; every screen rewrites the races                               |
| Infinite-query helpers (TanStack `useInfiniteQuery`) | Pages keyed by a page param                              | Solid caching; the cursor and the filter's lifetime are the app's job |
| Offset pagination                                    | `?page=3`                                                | Easy; rows shift and repeat when data changes                         |
| Sincpro `Reading`                                    | One object owns the cursor, the races and the definition | Headless and framework-free; the rules live once                      |

## How Sincpro does it, and why

- **The rules that are easy to get wrong live in one place**: the definition is asked for on the
  first page only; an answer that arrives after a newer one was asked for is dropped and the older
  request aborted; refining drops the cursor; a first page resumed from a cursor the server
  refuses is read again from the beginning; `dropped` is a warning, never a failure.
- **No cursor in application code.** `more()` follows it, and `resource.all(q)` walks every row
  one page at a time.
- **Invalidate, do not stream rows.** A source's `live` channel only says «this may be stale»;
  `follow()` reloads, debounced. Why the channel carries no rows is in [DESIGN.md](DESIGN.md).

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> loading: load()
    loading --> ready: first page
    ready --> loadingMore: more()
    loadingMore --> ready: next page appended
    ready --> loading: refine(q) · reload() · live invalidation
    loading --> loading: newer request (older aborted, its answer dropped)
```

## Executable example

A reading over two pages of three posted invoices: `more()` follows the cursor, `hasMore`
turns false, and `refine` starts again from the first page of a new filter:

```ts runnable
import assert from "node:assert/strict";

import { criteria, fromRows, resource } from "@sincpro/criteria";

type Invoice = { invoice_id: string; state: string; total: number };

const invoices = resource(
  fromRows<Invoice>(
    [
      { invoice_id: "i1", state: "posted", total: 500 },
      { invoice_id: "i2", state: "posted", total: 1500 },
      { invoice_id: "i3", state: "draft", total: 900 },
      { invoice_id: "i4", state: "posted", total: 200 },
    ],
    { identity: "invoice_id" },
  ),
);

const posted = criteria<Invoice>()
  .selection(["state", "=", "posted"])
  .order("-total")
  .limit(2);
const reading = invoices.read(posted);

await reading.load();
assert.deepEqual(
  reading.rows.map((invoice) => invoice.invoice_id),
  ["i2", "i1"],
);
assert.equal(reading.hasMore, true);

await reading.more();
assert.deepEqual(
  reading.rows.map((invoice) => invoice.invoice_id),
  ["i2", "i1", "i4"],
);
assert.equal(reading.hasMore, false);

await reading.refine(posted.selection(["total", ">", 1000]));
assert.deepEqual(
  reading.rows.map((invoice) => invoice.invoice_id),
  ["i2"],
);

const everyId: string[] = [];
for await (const invoice of invoices.all(criteria<Invoice>().limit(1)))
  everyId.push(invoice.invoice_id);
assert.equal(everyId.length, 4);
```

## Reference

### A reading

The rules that are easy to get wrong live in one place:

- the definition is asked for on the first page and not on the rest;
- an answer that arrives after a newer one was asked for is dropped — the race every search
  box loses — and the request in flight is aborted;
- refining drops the cursor, because it belongs to one ordering over one filter;
- a first page resumed from a cursor the server refuses is read again from the beginning,
  since a criteria that came back from a URL outlives the ordering it was written under;
- `dropped` is a warning, never a failure.

```ts
const reading = datasets.read(base);
await reading.load();
await reading.more();
await reading.refine(base.selection(searchOver(reading.meta!, typed)));
await reading.reload();

reading.subscribe(() => render()); // headless: React, Vue, Svelte, or nothing
reading.snapshot(); // the same object until something changes
```

When a source answers `live` — a channel that says "this may be stale", never rows, see
[DESIGN.md](DESIGN.md#real-time-invalidate-dont-stream-diffs) for why — a reading can keep itself current:

```ts
const stop = reading.follow(); // reloads on invalidation, debounced
// later
stop(); // closes the channel
```

`follow()` throws when the source has no `live`: there is nothing to invalidate the reading.

To walk everything, no cursor appears at all:

```ts
for await (const dataset of datasets.all(
  criteria<Dataset>().selection(["encoding", "=", "utf-8"]),
)) {
  // one page at a time, under the hood
}
```

## What it does not do

- It does not cache across readings: two readings of the same criteria read twice. A cache
  that takes an array key wraps `resource.page` with [`queryKeyFor`](react.md).
- `follow()` throws when the source has no `live` channel: there is nothing to invalidate it.
