# @sincpro/criteria-react

React hooks over [`@sincpro/criteria`](https://github.com/Sincpro-SRL/sincpro_criteria)'s
`Reading`/`Buckets`, and a query-key helper for a consumer that already has its own cache. A
separate package from the core on purpose — see [DESIGN.md](../../docs/DESIGN.md) for why —
because it needs `react` as a real dependency, and that must never leak into installing the
core for `Criteria`/`Source` alone.

There are two ways to use this, and picking between them is one question: **does your app
already have a query cache (react-query, SWR, …)?** If not,
`useReading` and `useBuckets` hold the reading; if it does, `queryKeyFor` gives that cache a
stable key.

```bash
npm install @sincpro/criteria @sincpro/criteria-react
```

The hooks, the query key, a permission merged with what the user typed, and server rendering are
documented, with a runnable example, in [React](../../docs/react.md).

## Development

```bash
make init           # from the repo root — installs the whole workspace
make test           # node --test over these hooks, react-test-renderer, no DOM needed
make typecheck
make build
```
