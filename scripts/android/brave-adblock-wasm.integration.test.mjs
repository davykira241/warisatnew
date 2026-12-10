import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initSync, BraveAdblockEngine } from "../../brave-adblock/pkg/warisat_brave_adblock.js";

const wasmPath = new URL("../../brave-adblock/pkg/warisat_brave_adblock_bg.wasm", import.meta.url);
initSync(fs.readFileSync(wasmPath));

test("compiled Brave adblock-rust WASM blocks a matching network rule", () => {
  const engine = new BraveAdblockEngine("||ads.example^");
  const blocked = engine.check(
    "https://ads.example/banner.js",
    "https://publisher.example/",
    "script",
    "GET"
  );
  assert.equal(blocked.shouldBlock, true);
});

test("compiled Brave adblock-rust WASM leaves unrelated resources untouched", () => {
  const engine = new BraveAdblockEngine("||ads.example^");
  const allowed = engine.check(
    "https://cdn.example/app.js",
    "https://publisher.example/",
    "script",
    "GET"
  );
  assert.equal(allowed.shouldBlock, false);
});
