import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const html = fs.readFileSync(path.join(repositoryRoot, "index.html"), "utf8");
const inlineScripts = [...html.matchAll(/<script(?![^>]*\\bsrc\\s*=)[^>]*>([\\s\\S]*?)<\\/script>/gi)]
  .map(match => match[1])
  .filter(source => source.trim().length > 0);

test("index.html contains at least one inline application script", () => {
  assert.ok(inlineScripts.length > 0, "No inline application script was found");
});

test("all inline application scripts compile without syntax errors", () => {
  inlineScripts.forEach((source, index) => {
    assert.doesNotThrow(() => new vm.Script(source, { filename: `index.inline-${index + 1}.js` }));
  });
});
