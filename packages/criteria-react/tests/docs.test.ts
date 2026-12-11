/**
 * The React page's examples run, as written: every ```ts runnable block of `docs/react.md` is
 * joined, in order, into one module and imported. The core's pages run in packages/criteria.
 */

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");

const RUNNABLE = ["docs/react.md"];

describe("documentation examples", () => {
  const out = join(here, ".examples");
  mkdirSync(out, { recursive: true });
  for (const page of RUNNABLE) {
    it(`${page} runs`, async () => {
      const text = readFileSync(join(root, page), "utf8");
      const blocks = [...text.matchAll(/```ts runnable\n([\s\S]*?)```/g)].map(
        (match) => match[1],
      );
      assert.ok(blocks.length > 0, `${page} has no runnable block`);
      const module = join(out, page.replace(/[/.]/g, "_") + ".mts");
      writeFileSync(module, blocks.join("\n"));
      await import(pathToFileURL(module).href);
    });
  }
});
