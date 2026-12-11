/**
 * The documentation's examples run, as written, and its links lead somewhere.
 *
 * Every ```ts runnable block of a page under the repository's `docs/` is joined, in order, into
 * one module and imported: a block that throws, or an `assert` that does not hold, fails the
 * page. A block without `runnable` is an excerpt and is only read. React's page runs in
 * packages/criteria-react, where React is installed.
 *
 * Every relative link of the READMEs and of `docs/` reaches a file, and every `#anchor` into a
 * Markdown page names one of its headings or an explicit `<a id>`.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

const RUNNABLE = [
  "docs/criteria.md",
  "docs/dynamic-values.md",
  "docs/merge-and-saved-readings.md",
  "docs/model-definition.md",
  "docs/sources.md",
  "docs/reading.md",
  "docs/grouping.md",
  "docs/analysis.md",
  "docs/engine.md",
];

/** The runnable blocks of a page, joined in order. */
function runnableOf(page: string): string {
  const text = readFileSync(join(root, page), "utf8");
  const blocks = [...text.matchAll(/```ts runnable\n([\s\S]*?)```/g)].map(
    (match) => match[1],
  );
  assert.ok(blocks.length > 0, `${page} has no runnable block`);
  return blocks.join("\n");
}

describe("documentation examples", () => {
  const out = join(here, ".examples");
  mkdirSync(out, { recursive: true });
  for (const page of RUNNABLE) {
    it(`${page} runs`, async () => {
      const module = join(out, page.replace(/[/.]/g, "_") + ".mts");
      writeFileSync(module, runnableOf(page));
      await import(pathToFileURL(module).href);
    });
  }
});

function anchorsOf(page: string): Set<string> {
  const text = readFileSync(page, "utf8").replace(/```[\s\S]*?```/g, "");
  const headings = [...text.matchAll(/^#{1,6} (.+)$/gm)].map((match) =>
    (match[1] ?? "")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\- ]/gu, "")
      .replace(/ /g, "-"),
  );
  const explicit = [...text.matchAll(/<a id="([^"]+)"><\/a>/g)].map(
    (match) => match[1] ?? "",
  );
  return new Set([...headings, ...explicit]);
}

describe("documentation links", () => {
  const pages = [
    "README.md",
    "packages/criteria/README.md",
    "packages/criteria-react/README.md",
    ...readdirSync(join(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/${name}`),
  ];
  for (const page of pages) {
    it(`${page} links only to what exists`, () => {
      const path = join(root, page);
      const text = readFileSync(path, "utf8").replace(/```[\s\S]*?```/g, "");
      const broken: string[] = [];
      for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1] ?? "";
        if (/^(https?:|mailto:)/.test(target)) continue;
        const [file = "", anchor] = target.split("#");
        const reached = file ? resolve(dirname(path), file) : path;
        if (!existsSync(reached)) broken.push(target);
        else if (anchor && reached.endsWith(".md") && !anchorsOf(reached).has(anchor))
          broken.push(target);
      }
      assert.deepEqual(broken, []);
    });
  }
});
