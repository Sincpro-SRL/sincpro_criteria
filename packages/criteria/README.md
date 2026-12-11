# @sincpro/criteria

The read grammar of the Sincpro engine, in TypeScript, and the machinery that drives it. One
object says what to bring — the filter, the ordering, the page, what to expand, how to group —
and the answer says what the model is, so a client never carries a schema of its own.

**No transport, no framework, no dependencies.** Where the rows come from is one function you
write; everything else is here.

```bash
npm install @sincpro/criteria
```

## Quick start

```ts
import { criteria, pack, pageFrom, resource } from "@sincpro/criteria";

// The only thing that touches the outside world: one function.
const datasets = resource<Dataset>(async (q) =>
  pageFrom(await fetch(`/datasets?criteria=${pack(q)}`).then((r) => r.json())),
);

const reading = datasets.read(
  criteria<Dataset>()
    .selection(["encoding", "=", "utf-8"], ["row_count", ">", 1000])
    .order("-registered_at")
    .limit(100),
);

await reading.load();
await reading.more(); // infinite scroll — the cursor never appears in your code

reading.rows;
reading.count; // {value: 197, exact: true}
reading.meta; // what may be filtered, ordered and grouped
reading.dropped; // what the model could not answer, and why
reading.hasMore;
```

Rows already in hand are a source too, with nothing to write:

```ts
import { fromRows, resource } from "@sincpro/criteria";

const datasets = resource(fromRows(rows)); // filter, sort, page, group and pivot, in memory
```

## Documentation

One page per component, in the repository's [`docs/`](../../docs/README.md):

| Page                                                         | What it covers                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------- |
| [A criteria](../../docs/criteria.md)                         | The builder, triples, `selection.any`/`negate`, archived, typing |
| [Dynamic values](../../docs/dynamic-values.md)               | `dynamic.today()`, `context`, `period`, `field`, `resolve`       |
| [Merging and saving](../../docs/merge-and-saved-readings.md) | `merge`'s law, `forSaving`, `pack`, `unpack`                     |
| [The model definition](../../docs/model-definition.md)       | `metaFromContract`, `validate`, `explain`, `searchOver`          |
| [Sources](../../docs/sources.md)                             | `Source`, `pageFrom`, `fromRows`, `restSource`, `rpcSource`      |
| [A reading](../../docs/reading.md)                           | `Reading`: `load`, `more`, `refine`, `follow`, `all`             |
| [Grouping](../../docs/grouping.md)                           | `groupBy`, `measures`, parts, `fill`, the two orders, `pivot`    |
| [Analysis](../../docs/analysis.md)                           | `derive`, `asSeries`, `asTable`, `fillGaps`                      |
| [The in-memory engine](../../docs/engine.md)                 | `matches`, `filtered`, SQL semantics, parity with the server     |

## Development

```bash
make init           # install
make test           # node --test over the TypeScript sources
make typecheck      # tsc --noEmit, which also checks the @ts-expect-error contract in tests
make verify-format  # eslint --fix + prettier + doctor, and fails if anything changed
make doctor         # the traps tsc does not catch — see docs/GOTCHAS.md
make build          # dist/ (JS + .d.ts)
```

## License

MIT © Sincpro SRL
