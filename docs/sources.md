# Sources: where rows come from

The only seam between this package and the outside world is a **source**: a function that takes
a criteria and answers a page. `resource(source)` gives the reads everything else uses — `page`,
`groups`, `pivot`, `all`, `read`, `group`. `fromRows` answers over rows in hand; `restSource` and
`rpcSource` call a `sincpro_framework` service over REST or JSON-RPC 2.0.

## The problem: the same list behind three transports

An invoice list starts as a mock over an array, moves to the REST route the backend publishes,
and later calls the service over JSON-RPC from a worker. When each transport has its own client,
the screen is rewritten three times: the parameter that carries the filter changes, the field
that holds the rows changes, the next-page token moves, and an error from one wire looks nothing
like an error from another.

## The engineering concept

- **Ports and Adapters** ([Cockburn](https://alistair.cockburn.us/hexagonal-architecture/)): the
  package owns one port (`Source`); each transport is an adapter that satisfies it.
- **[JSON-RPC 2.0](https://www.jsonrpc.org/specification)**: a method name and `params` in one
  POST; `sincpro_framework` names a method `{namespace}.{operation}`.
- **Problem Details** ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)): a failure is one
  readable shape; here `kind`, `reason`, `next_step`, `retryable`, `retry_after` and `errors`, the
  same over REST and JSON-RPC.

## How the industry solves it, and the alternatives

| Approach                                      | How                                          | Trade-off                                                           |
| --------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| A hand-written client per endpoint            | `fetch` and parsing in each screen           | Full control; repeated per screen and per transport                 |
| Generated SDKs (OpenAPI generators)           | One method per route                         | Typed calls; the read grammar is lost in per-route parameters       |
| Data-fetching libraries (TanStack Query, SWR) | Cache around any promise                     | Cache and retries; they do not know what a page or a cursor is      |
| Sincpro `Source` + `resource`                 | One function per transport, one `Page` shape | Swap the transport, keep the screen; caching stays the app's choice |

## How Sincpro does it, and why

- **One function.** A source that only reads is `resource(async (q) => …)`. `group` and `pivot`
  are optional; a source without them says so, and `groupLocally: true` groups the matching rows
  here instead — opt-in, because a screen that quietly downloads a table is worse than one that
  says the source cannot group.
- **One answer shape.** `pageFrom(answer, meta)` turns the paginated DTO into `Page` (`rows`,
  `cursor`, `count`, `model_version`, `dropped`); it takes whichever array is not part of the
  envelope, so `invoices` or `lines` both work. `groupsFrom` reads `groups`.
- **The backend's wires, as they are.** `restSource` sends `GET {url}?criteria=<json>`, the query
  parameter the REST entrypoint reads; `rpcSource` sends `params: { criteria }` and an optional
  `context` beside it. Neither guesses a route or a method name: they are given.
- **One failure.** `RestError` and `RpcError` both carry `problem`, so a screen handles a refusal
  once whichever wire it came over.

```mermaid
flowchart LR
    Screen["screen: resource.page(q)"] --> R["resource"]
    R --> Src{"Source"}
    Src --> Rows["fromRows(rows)<br/>in memory"]
    Src --> Rest["restSource(url)<br/>GET ?criteria="]
    Src --> Rpc["rpcSource(url, methods)<br/>POST params.criteria"]
    Rest --> PF["pageFrom → Page"]
    Rpc --> PF
```

## Executable example

The same criteria over JSON-RPC: the request carries the method, `params.criteria` and the
context; the answer's `invoices` become the page's rows:

```ts runnable
import assert from "node:assert/strict";

import { criteria, resource } from "@sincpro/criteria";
import { rpcSource } from "@sincpro/criteria/rpc";

type Invoice = { invoice_id: string; state: string };

const sent: Array<Record<string, unknown>> = [];
const fakeFetch: typeof fetch = async (_url, init) => {
  sent.push(JSON.parse(String(init?.body)));
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        invoices: [{ invoice_id: "i1", state: "posted" }],
        cursor: null,
        count: { value: 1, exact: true },
      },
    }),
    { headers: { "content-type": "application/json" } },
  );
};

const invoices = resource<Invoice>(
  rpcSource(
    "https://api.example.com/rpc",
    { read: "accounting.list_invoices" },
    { fetch: fakeFetch, context: () => ({ company_id: "co-1" }) },
  ),
);

const page = await invoices.page(
  criteria<Invoice>().selection(["state", "=", "posted"]).limit(50),
);

assert.equal(sent[0]?.method, "accounting.list_invoices");
assert.deepEqual(sent[0]?.params, {
  criteria: {
    selection: { field: "state", operator: "=", value: "posted" },
    pagination: { limit: 50 },
  },
});
assert.deepEqual(sent[0]?.context, { company_id: "co-1" });
assert.deepEqual(page.rows, [{ invoice_id: "i1", state: "posted" }]);
```

## Reference

### The `Source` seam

The whole seam between this package and the outside world is one function:

```ts
interface Source<T> {
  read(criteria: Criteria<T>, signal?: AbortSignal): Awaitable<Page<T>>;
  group?(criteria: Criteria<T>, signal?: AbortSignal): Awaitable<Page<Bucket<T>>>;
  pivot?(criteria: Criteria<T>, axes: Axes<T>, signal?: AbortSignal): Awaitable<Pivot>;
}
```

A source that only reads is written as the bare function: `resource(async (q) => …)`.

`pageFrom(answer)` turns whatever the server sent into the `Page` everything else reads, so a
REST adapter is one line and a JSON-RPC one is another; `groupsFrom(answer)` reads a grouped
answer's `groups`, by their name. `group` and `pivot` are optional: a
source without them says so, and `resource(source, { groupLocally: true })` will read the
matching rows and group them here instead — opt-in, because a screen that quietly downloads a
table is worse than one that says the source cannot group. It reads every row that matches, whole, and
folds them by the definition the source gives; `clock` is the zone its months are cut on.

`@sincpro/criteria/rest` writes that one line for the common case — `GET {baseUrl}?criteria=…`.
`group()` reuses that same URL by default: the criteria's own `grouping` is what asks for it,
not a path this package would otherwise have to guess. Pass `groupUrl` only when a backend
genuinely answers grouping at a different endpoint (some do — that is the backend's routing
choice to declare, never this package's to assume):

```ts
import { restSource } from "@sincpro/criteria/rest";

const datasets = resource<Dataset>(
  restSource("/datasets", {
    headers: () => ({ Authorization: `Bearer ${token()}` }),
    // groupUrl: "/datasets/groups",  // only if that backend actually routes it separately
  }),
);
```

A non-2xx answer throws `RestError` with the status, the body and `problem` — the engine's
failure read into one shape (`kind`, `reason`, `next_step`, `retryable`, `retry_after`, and
`errors` as JSON pointers), the same one `RpcError.problem` carries, so a screen handles a
refusal once whichever wire it came over. `readProblem(body)` reads one from any body.
There is no `pivot`: no endpoint anywhere follows a convention for one yet.

A page may come in another format than JSON — a search of millions answers Parquet to a client
that reads it. `decode` is the seam: it decides by the response's headers, answers the envelope
JSON would have sent, or `undefined` to leave the body to JSON. This package knows no format but
JSON; @sincpro/client-framework plugs its Parquet decoder here.

```ts
restSource("/entries", { decode: (response, signal) => myDecoder(response, signal) });
```

`@sincpro/criteria/rpc` does the same over the framework's own JSON-RPC 2.0 entrypoint — every
read `Query` there carries one field, `criteria`, so a method call is `{criteria: plain(...)}`
in `params`, no packing needed (there is no URL length to save):

```ts
import { rpcSource } from "@sincpro/criteria/rpc";

const datasets = resource<Dataset>(
  rpcSource("/rpc", {
    read: "catalog.list_datasets",
    group: "catalog.group_datasets",
  }),
);
```

A transport failure or a JSON-RPC `error` in the envelope both throw `RpcError`, carrying the
JSON-RPC error object (`code`, `message`, `data`). The framework names a method
`{namespace}.{operation}` — the context's group and the `Query` in snake_case, so
`CommandListDatasets` in `catalog` is `catalog.list_datasets` — and a project may rename one
with `@rpc("…")`, so this asks for the names rather than guessing them.

**`selection.any`/`selection.negate`, a saved reading, a permission merged with what the user typed —
none of it is transport-specific.** Both `restSource` and `rpcSource` send whatever `Criteria<T>`
they are handed through `pack`/`plain`; a criteria built by [`merge`](merge-and-saved-readings.md)
travels identically whether `read()` ends up calling `restSource` or `rpcSource` — the
addon does not know or care how the `selection` tree is shaped.

### TypeScript, no server

`fromRows` answers the same criteria over an array. The lines below are already in hand, so
there is no partner to expand and no `specification` to send. Point the same criteria at a
service later by swapping the source. `InvoiceLine` is
[the accounting model](criteria.md#the-accounting-model).

```ts
import { criteria, fromRows, resource } from "@sincpro/criteria";

const lines = resource(
  fromRows<InvoiceLine>(
    [
      {
        line_id: "l1",
        name: "Hosting",
        account_id: "4100",
        analytic_account_id: "a-ops",
        debit: 1200,
        credit: 0,
        date: "2026-01-15",
      },
      {
        line_id: "l2",
        name: "Rent",
        account_id: "6100",
        analytic_account_id: null,
        debit: 800,
        credit: 0,
        date: "2026-02-01",
      },
    ],
    { identity: "line_id" },
  ),
);

const page = await lines.page(
  criteria<InvoiceLine>()
    .selection(["analytic_account_id", "is null", false], ["debit", ">", 1000])
    .order("-date")
    .limit(20),
);

page.rows; // the hosting line
page.count; // { value: 1, exact: true }

// «today» and «this month» are the ones of whoever asks, UTC without a clock
fromRows(orders, { meta, clock: "America/La_Paz" });
```

### JSON-RPC against sincpro_framework

This is the usual way a TypeScript app talks to a service built on the framework.

On the server, a listing is a `Query`. The framework's RPC gateway publishes it under
`{namespace}.{operation}` — `CommandListInvoices` in a group whose namespace is `accounting`
becomes `accounting.list_invoices`. The live list is `GET /openrpc.json` on that service
(`rpc.discover` returns the same document).

```python
from sincpro_framework.ddd.query import Query, ResponsePaginatedQuery

class CommandListInvoices(Query):
    pass

class ResponseListInvoices(ResponsePaginatedQuery):
    invoices: list[Invoice]

class CommandListInvoiceLines(Query):
    pass

class ResponseListInvoiceLines(ResponsePaginatedQuery):
    lines: list[InvoiceLine]
```

The analytic report is a third query, the one whose answer is buckets. Its method is named the
same way (`accounting.group_invoice_lines`). The records keep the response's own field name;
`pageFrom` takes whichever array is not part of the envelope, and `groupsFrom` the buckets under
`groups`. sincpro_framework's own `Search` answers both on the same method when the criteria
groups (3.37.2), so `group` may name `read`'s method.

On the client, one resource per query. `params` is always `{ criteria: <the plain object> }`.
`postedSales` is [the invoice list](criteria.md#invoices-with-the-partner-and-the-lines) and
`byAnalytic` [the analytic report](grouping.md#analytic-accounting).

```ts
import { resource } from "@sincpro/criteria";
import { RpcError, rpcSource } from "@sincpro/criteria/rpc";

const rpc = {
  headers: () => ({ Authorization: `Bearer ${token()}` }),
  // Merged server-side with the context the transport already attached.
  context: () => ({ company_id: currentCompany() }),
};

const invoices = resource<Invoice>(
  rpcSource("https://api.example.com/rpc", { read: "accounting.list_invoices" }, rpc),
);

const lines = resource<InvoiceLine>(
  rpcSource(
    "https://api.example.com/rpc",
    { read: "accounting.list_invoice_lines", group: "accounting.group_invoice_lines" },
    rpc,
  ),
);

try {
  const page = await invoices.page(postedSales);
  page.rows; // invoices, each with partner.name and lines[]

  const report = await lines.groups(byAnalytic);
  report.rows; // one bucket per analytic account, months nested in bucket.groups
} catch (error) {
  if (error instanceof RpcError) {
    console.error(error.rpcError.code, error.rpcError.message);
  }
}
```

What leaves the browser for the list. `params.criteria` is `plain(postedSales)` and `context`
rides beside `params`, not inside the criteria. The `selection` and the `specification` here are
cut down to the shape; the call sends every condition and every nested field of
`postedSales`:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "accounting.list_invoices",
  "params": {
    "criteria": {
      "selection": {
        "all": [
          { "field": "move_type", "operator": "=", "value": "out_invoice" },
          { "field": "state", "operator": "=", "value": "posted" }
        ]
      },
      "order": [{ "field": "invoice_date", "descending": true }, { "field": "number" }],
      "pagination": { "limit": 50 },
      "specification": {
        "partner": { "specification": { "name": {} } },
        "lines": {
          "selection": {
            "field": "analytic_account_id",
            "operator": "is null",
            "value": false
          },
          "pagination": { "limit": 20 }
        }
      }
    }
  },
  "context": { "company_id": "co-1" }
}
```

**`context` is the framework's, and it is optional.** It is the JSON-RPC field the entrypoint
already reads (`sincpro_framework/entrypoints/rpc`): a plain object merged into the call —
tenant, locale, whatever that service decided to carry. It is not a React context and it is
not a package you install. Leave `context` out and the call is still a valid criteria read.
A function is called on every request, so a value that changes (the current tenant) stays
current.

The answer is the same paginated DTO a REST route returns for that command. `pageFrom` reads
`rows`, `cursor`, `count`, `model_version` and `dropped` out of it.

The next page is the cursor the previous page handed back. A reading holds that for you:

```ts
const reading = invoices.read(postedSales);
await reading.load();
await reading.more();
reading.rows; // both pages, lines included
reading.hasMore;
```

### REST

A framework service that exposes the same query over REST already accepts one query
parameter, `criteria`, holding the plain JSON of `q`, URL-encoded.

```ts
import { resource } from "@sincpro/criteria";
import { restSource } from "@sincpro/criteria/rest";

const invoices = resource<Invoice>(
  restSource("https://api.example.com/invoices", {
    headers: () => ({ Authorization: `Bearer ${token()}` }),
  }),
);

const page = await invoices.page(postedSales);
```

That is `GET /invoices?criteria=<json>`, readable and writable by hand. The same `postedSales`
object goes out; a route that already carries a query (`/invoices?tenant_id=acme`) keeps it.
Grouping reuses the same URL; pass `groupUrl` only when that backend answers groups somewhere
else.

## What it does not do

- It does not cache, retry or deduplicate requests: that belongs to the application's cache
  (see [React](react.md) for `queryKeyFor`).
- It has no `pivot` over REST or JSON-RPC: no backend endpoint publishes one yet; `fromRows`
  answers it in memory.
- It decodes JSON only. Another format plugs in through `decode`; `@sincpro/client-framework`
  plugs its Parquet decoder there.
