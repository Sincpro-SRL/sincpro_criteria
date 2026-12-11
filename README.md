# sincpro_criteria

Build a **Criteria** in TypeScript and send it to a service written with
[`sincpro_framework`](https://github.com/Sincpro-SRL/sincpro_framework).

A criteria is one object: the filter, the order, the page, what to expand, how to group. In
Python that object is `Criteria` (`sincpro_framework/ddd/criteria`). This repository is the
client that constructs the same JSON, so a screen, a script or a saved reading all ask in the
language the framework already reads.

```bash
npm install @sincpro/criteria
```

React, when the screen needs a hook:

```bash
npm install @sincpro/criteria @sincpro/criteria-react
```

`@sincpro/criteria` has no runtime dependencies. It does not import the Python framework. The
two sides meet on the wire: you send `criteria`, the service answers a page.

## Documentation

Every component has its page in [`docs/`](docs/README.md): the problem it solves, the
engineering concept behind it, how the industry solves it, how this package does it and why, a
runnable example and the reference.

| If you are…                                          | Start here                                                 |
| ---------------------------------------------------- | ---------------------------------------------------------- |
| Listing invoices with their partner and lines        | [A criteria](docs/criteria.md)                             |
| Calling a `sincpro_framework` service                | [Sources: REST and JSON-RPC](docs/sources.md)              |
| Building an infinite list or a search box            | [A reading](docs/reading.md)                               |
| Building analytic totals by account and month        | [Grouping](docs/grouping.md), [analysis](docs/analysis.md) |
| Building a filter form or a column menu              | [The model definition](docs/model-definition.md)           |
| Saving a view, or merging a permission with a search | [Merging and saving](docs/merge-and-saved-readings.md)     |
| Filtering on «today» or «the current user»           | [Dynamic values](docs/dynamic-values.md)                   |
| Filtering rows you already have                      | [The in-memory engine](docs/engine.md)                     |
| Rendering that reading in React                      | [React](docs/react.md)                                     |

## Packages

| Package                                                        |                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------ |
| [`@sincpro/criteria`](packages/criteria/README.md)             | Grammar, builder, in-memory engine, REST and JSON-RPC. |
| [`@sincpro/criteria-react`](packages/criteria-react/README.md) | `useReading`, `useBuckets`, `queryKeyFor`.             |

Where a new addon belongs, and why a live update invalidates a reading instead of streaming
row diffs, is [docs/DESIGN.md](docs/DESIGN.md). Versions of the two packages move together.

## Development

Node 22 or newer.

```bash
make init            # install
make test            # both packages
make typecheck
make verify-format   # eslint, prettier, doctor; fails if the tree changed
```

## License

MIT © Sincpro SRL
