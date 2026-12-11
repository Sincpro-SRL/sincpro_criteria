# Documentation

One page per component. Each page starts from the problem it solves, names the engineering
concept and how the industry solves it, says how this package does it and why, and ends with a
runnable example, the reference, and what it does not do.

## Where to start

| If you are…                                    | Start here                                            |
| ---------------------------------------------- | ----------------------------------------------------- |
| Listing invoices with their partner and lines  | [A criteria](criteria.md)                             |
| Calling a `sincpro_framework` service          | [Sources](sources.md)                                 |
| Building an infinite list or a search box      | [A reading](reading.md)                               |
| Building a report by account and month         | [Grouping](grouping.md), then [analysis](analysis.md) |
| Building a filter form or a column menu        | [The model definition](model-definition.md)           |
| Rendering in React or keying an existing cache | [React](react.md)                                     |
| Filtering rows already in hand, offline        | [The in-memory engine](engine.md)                     |

## Every page

| Page                                              | The question it answers                                                 |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| [A criteria](criteria.md)                         | How is a read written, and what travels?                                |
| [Dynamic values](dynamic-values.md)               | How does a saved filter mean «today» or «me» when it is opened?         |
| [Merging and saving](merge-and-saved-readings.md) | How do a permission, a saved view and typed text combine, and persist?  |
| [The model definition](model-definition.md)       | What may be filtered, sorted and grouped, checked before sending?       |
| [Sources](sources.md)                             | Where do rows come from: memory, REST, JSON-RPC?                        |
| [A reading](reading.md)                           | How does a list page, refine and stay current without races?            |
| [Grouping](grouping.md)                           | How are buckets, measures, drill-down and pivots asked for?             |
| [Analysis](analysis.md)                           | How are shares, running totals, series and gaps worked out?             |
| [The in-memory engine](engine.md)                 | How does a filter answer over rows in hand exactly as the server does?  |
| [React](react.md)                                 | How does a component render a reading, or a cache key it?               |
| [Design](DESIGN.md)                               | Where does a new addon belong, and why invalidate instead of streaming? |
| [Maintaining the documentation](documentation.md) | How is a page written and its examples checked?                         |

## Who depends on what

```
your app
  └── @sincpro/criteria          builds the criteria, reads the page
        └── (no packages)
  └── @sincpro/criteria-react    optional; peers: react, @sincpro/criteria

the service you call
  └── sincpro_framework          defines Criteria, validates it, answers the page
```

| This repository                             | The framework                                                    |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `criteria()`, `selection`, `plain`, `merge` | `ddd/criteria` — the object and the merge law                    |
| `@sincpro/criteria/engine`                  | `ddd/criteria/evaluate.py` — the in-memory specification         |
| `pageFrom`, `model_version`, `dropped`      | the paginated answer                                             |
| `metaFromContract`, `versionOf`             | `ddd/metamodel` — the contract a model is published as           |
| `@sincpro/criteria/rpc`                     | `POST /rpc`, method `{namespace}.{operation}`, `params.criteria` |
| `@sincpro/criteria/rest`                    | the REST entrypoint's `criteria` query parameter                 |

The grammar is defined in the framework. This repository mirrors it, and a parity suite runs the
same cases through both in-memory engines. The language as the engine writes it is
[`docs/core/persistence/criteria.md`](https://github.com/Sincpro-SRL/sincpro_framework/blob/main/docs/core/persistence/criteria.md)
in sincpro_framework. When the law changes, it changes there first.
