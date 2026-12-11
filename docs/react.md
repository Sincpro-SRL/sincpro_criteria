# React: `useReading`, `useBuckets` and `queryKeyFor`

`@sincpro/criteria-react` binds a [reading](reading.md) and a [grouping](grouping.md) to a React
component: `useReading(resource, criteria)` and `useBuckets(resource, criteria)` render the rows
or the buckets and re-render when they change. When the application already has a cache,
`queryKeyFor(prefix, criteria)` gives it a stable key instead. It is a separate package so the
core never pulls in React.

## The problem: a list that refetches on every render

An invoice list writes its criteria inline: `useReading(invoices, criteria().selection(...))`.
Every render builds a new object, so a hook keyed by identity starts a new request each time and
the list flickers forever. Another screen already uses TanStack Query and needs a cache key for
the same read; a hand-written `JSON.stringify` key changes with property order and leaks the
cursor into the cache.

## The engineering concept

- **External store subscription**: React reads a store outside its state through
  [`useSyncExternalStore`](https://react.dev/reference/react/useSyncExternalStore), which keeps
  concurrent rendering consistent.
- **Structural keys**: a cache keys a request by its value, as
  [TanStack Query keys](https://tanstack.com/query/latest/docs/framework/react/guides/query-keys)
  do; two equal criteria must produce the same key.
- **Server rendering and hydration**: what the server already read is handed to the client so
  hydrating asks nothing again.

## How the industry solves it, and the alternatives

| Approach                            | How                                             | Trade-off                                                            |
| ----------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| `useEffect` + `useState` per screen | Fetch on mount and on change                    | Simple; the races and the key are each screen's job                  |
| TanStack Query / SWR alone          | A cache around any promise                      | Mature caching; pages and cursors are the app's job                  |
| A state library (Redux, Zustand)    | Lists in a global store                         | Centralized; boilerplate per list                                    |
| `@sincpro/criteria-react`           | Hooks over `Reading`/`Buckets`, or only the key | The reading's rules plus React's store contract; no cache of its own |

## How Sincpro does it, and why

- **Keyed by the packed criteria.** The hooks and `queryKeyFor` key by `pack(plain(criteria))`,
  so a criteria written inline on every render does not restart the request.
- **No cache of its own.** `useReading` and `useBuckets` hold one reading per mounted component;
  an application with a cache takes only `queryKeyFor`, and this package imports no cache.
- **Server-ready.** Both hooks render on the server; given the page the server already read
  (`{ page }`), hydrating asks nothing again. The modules that call a hook start with
  `"use client"`, so a Server Component may import `queryKeyFor`.
- **Merging stays in the core.** A permission merged with what the user typed is `merge` from
  `@sincpro/criteria`, called once in a small custom hook.

```mermaid
flowchart LR
    C["component: useReading(resource, q)"] --> K["key = pack(plain(q))"]
    K --> R["Reading (one per key)"]
    R --> S["useSyncExternalStore(subscribe, snapshot)"]
    S --> C
    Q["useQuery({ queryKey: queryKeyFor(prefix, q) })"] --> Cache["the app's cache"]
```

## Executable example

The same criteria written twice gives the same cache key, and a component renders the rows a
reading loaded:

```ts runnable
import assert from "node:assert/strict";

import { criteria, fromRows, resource } from "@sincpro/criteria";
import { queryKeyFor, useReading } from "@sincpro/criteria-react";
import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

type Invoice = { invoice_id: string; state: string };

const posted = () => criteria<Invoice>().selection(["state", "=", "posted"]).limit(20);
assert.deepEqual(queryKeyFor(["invoices"], posted()), queryKeyFor(["invoices"], posted()));

const invoices = resource(
  fromRows<Invoice>(
    [
      { invoice_id: "i1", state: "posted" },
      { invoice_id: "i2", state: "draft" },
    ],
    { identity: "invoice_id" },
  ),
);

function InvoiceList() {
  const { rows, status } = useReading(invoices, posted());
  return React.createElement(
    "p",
    null,
    status === "ready" ? rows.map((r) => r.invoice_id).join(",") : status,
  );
}

let renderer: ReactTestRenderer | undefined;
await act(async () => {
  renderer = create(React.createElement(InvoiceList));
});
assert.deepEqual(renderer?.toJSON(), { type: "p", props: {}, children: ["i1"] });
```

## Reference

### The invoice list and the analytic report in React

`@sincpro/criteria-react` is a separate package so installing the core never pulls in React.
It takes the same `resource` a [source](sources.md) builds — an in-memory one, an RPC one, a
REST one. `postedSales` and `byAnalytic` are
[the invoice list](criteria.md#invoices-with-the-partner-and-the-lines) and
[the analytic report](grouping.md#analytic-accounting).

```tsx
import { resource } from "@sincpro/criteria";
import { rpcSource } from "@sincpro/criteria/rpc";
import { useBuckets, useReading } from "@sincpro/criteria-react";

const invoices = resource<Invoice>(
  rpcSource("https://api.example.com/rpc", { read: "accounting.list_invoices" }),
);
const lines = resource<InvoiceLine>(
  rpcSource("https://api.example.com/rpc", {
    read: "accounting.list_invoice_lines",
    group: "accounting.group_invoice_lines",
  }),
);

function InvoiceList() {
  const { rows, status, hasMore, more } = useReading(invoices, postedSales);

  if (status === "loading") return <p>Loading…</p>;
  return (
    <ul>
      {rows.map((invoice) => (
        <li key={invoice.invoice_id}>
          {invoice.number} · {invoice.partner?.name} · {invoice.lines?.length ?? 0} lines
        </li>
      ))}
      {hasMore && <button onClick={() => more()}>More</button>}
    </ul>
  );
}

function AnalyticReport() {
  const { buckets, status } = useBuckets(lines, byAnalytic);
  if (status === "loading") return <p>Loading…</p>;
  return (
    <ul>
      {buckets.map((bucket) => (
        <li key={String(bucket.value)}>
          {String(bucket.value)} · debit {String(bucket.measures?.debit)}
        </li>
      ))}
    </ul>
  );
}
```

The hook is keyed by the packed criteria, so writing `criteria()` inline on every render does
not restart the request.

If the app already has TanStack Query (or any cache that takes an array key), skip the hook
and take only the key. This package does not import react-query.

```tsx
import { useQuery } from "@tanstack/react-query";
import type { Criteria } from "@sincpro/criteria";
import { queryKeyFor } from "@sincpro/criteria-react";

function useInvoices(q: Criteria<Invoice>) {
  return useQuery({
    queryKey: queryKeyFor(["accounting", "invoices"], q),
    queryFn: ({ signal }) => invoices.page(q, signal),
  });
}
```

### No cache of your own: `useReading` / `useBuckets`

`Reading` and `Buckets` are already `useSyncExternalStore`-shaped stores. These hooks own the
lifecycle a store by itself cannot: create one per `(resource, criteria)` pair, load it once,
clean it up on unmount.

```tsx
import { useReading } from "@sincpro/criteria-react";
import { criteria } from "@sincpro/criteria";

function DatasetList({ resource, selection }: Props) {
  const { rows, status, hasMore, more } = useReading(
    resource,
    criteria<Dataset>().selection(selection).limit(50),
  );

  if (status === "loading") return <Spinner />;
  return <List rows={rows} onEndReached={more} hasMore={hasMore} />;
}
```

`useBuckets` is the grouping counterpart:

```tsx
import { useBuckets } from "@sincpro/criteria-react";

function EncodingBreakdown({ resource }: Props) {
  const { buckets, status } = useBuckets(resource, criteria<Dataset>().groupBy("encoding"));
  return <BarChart data={buckets} />;
}
```

Both are keyed by `pack(criteria)`, not by object identity — a `criteria` literal built fresh
on every render does not restart the reading.

### Already have a cache: `queryKeyFor`

Reusing `Reading` here would be a second cache fighting the one you already trust.
`queryKeyFor` is the one line that was missing — a stable key from a criteria, so two requests
that ask the same question hit the same cache entry:

```tsx
import { useQuery } from "@tanstack/react-query";
import { queryKeyFor } from "@sincpro/criteria-react";

function useDatasets(criteria: Criteria<Dataset>) {
  return useQuery({
    queryKey: queryKeyFor(["catalog", "datasets"], criteria),
    queryFn: ({ signal }) => datasets.page(criteria, signal),
  });
}
```

This package never imports `react-query`, `SWR`, or anything like them — `queryKeyFor` returns
a plain array, so it works with whichever cache you already have.

### Combining a permission with what the user typed

Merging is `@sincpro/criteria`'s job (`merge`, plain functions, no React in it) — this package
adds nothing to that law, it just gives you a place to call it once instead of at every call
site. A small custom hook is the natural shape, not a HOC — nothing here needs to wrap a
component to do this:

```tsx
import { criteria, merge, plain, selection } from "@sincpro/criteria";
import { useReading } from "@sincpro/criteria-react";

function usePermissionedAccounts(resource: Resource<Account>, typed: Expression<Account>) {
  const permission = criteria<Account>().selection(
    selection.any(["region", "=", "north"], ["owner", "=", useCurrentUser()]),
  );
  const asked = merge(plain(permission), plain(criteria<Account>().selection(typed)));
  return useReading(resource, asked);
}
```

`asked` is what actually reaches the network — the user's filter narrows the permission, it
can never widen past it, because `selection` always merges by AND. See [the law for merging two of them](merge-and-saved-readings.md#the-law-for-merging-two-of-them)
for what merge does with the rest of a criteria (order, pagination,
grouping), not just `selection`. `.selection()` is the method that writes that field.

### Server rendering and Server Components

Both hooks render on the server. Hand them what the server already read for the same
criteria — `useReading(resource, criteria, { page })` with `resource.page(criteria)`,
`useBuckets(resource, criteria, { page })` with `resource.groups(criteria)` — and the HTML
carries it and hydrating asks nothing again; without it they render `idle`, and the browser
loads them as a SPA does.

A **Server Component** (Next.js App Router, …) may import from `@sincpro/criteria-react`. The
modules that call a hook start with `"use client"` — the first statement of each file in
`dist/` too, and `tests/client-boundary.test.ts` keeps it that way — so the hooks reach the
server as client references, and `queryKeyFor`, which calls none, stays callable there. The
hooks themselves run in a client component of your own, as any hook does:

```tsx
// app/datasets/page.tsx — a Server Component
export default async function RecentDatasets() {
  const page = await datasets.page(recent);
  return <DatasetList page={page} />; // a "use client" component: useReading(…, { page })
}
```

## What it does not do

- It does not cache between components or retry: that is the application's cache, keyed with
  `queryKeyFor`.
- It does not merge permissions: `merge` lives in `@sincpro/criteria`; the hook only gives a
  place to call it once.
