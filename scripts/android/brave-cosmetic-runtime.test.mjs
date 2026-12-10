import test from "node:test";
import assert from "node:assert/strict";
import { buildBraveCosmeticScript } from "./brave-cosmetic-runtime.mjs";

test("Brave cosmetic runtime applies static selectors and parses procedural filters", () => {
  const code = buildBraveCosmeticScript({
    hideSelectors: [".advert", "#sponsor"],
    proceduralActions: [
      JSON.stringify({
        selector: [
          { type: "css-selector", arg: ".card" },
          { type: "has-text", arg: "Sponsored" }
        ],
        action: { type: "remove" }
      })
    ]
  });
  assert.ok(code.includes(".advert{display:none!important"));
  assert.ok(code.includes("JSON.parse(value)"));
  assert.ok(code.includes('op.type==="has-text"'));
  assert.ok(code.includes('type==="remove"'));
  assert.ok(code.includes("MutationObserver"));
  assert.doesNotThrow(() => new Function(code));
});

test("Brave cosmetic runtime supports style and attribute/class actions", () => {
  const code = buildBraveCosmeticScript({
    proceduralActions: [
      JSON.stringify({ selector: [{ type: "css-selector", arg: ".one" }], action: { type: "style", arg: "opacity:0!important" } }),
      JSON.stringify({ selector: [{ type: "css-selector", arg: ".two" }], action: { type: "remove-attr", arg: "onclick" } }),
      JSON.stringify({ selector: [{ type: "css-selector", arg: ".three" }], action: { type: "remove-class", arg: "tracking" } })
    ],
    injectedScript: "window.__braveScriptletProbe=true;"
  });
  assert.ok(code.includes('type==="style"'));
  assert.ok(code.includes('type==="remove-attr"'));
  assert.ok(code.includes('type==="remove-class"'));
  assert.ok(code.includes('op.type==="matches-css-before"'));
  assert.ok(code.includes('op.type==="xpath"'));
  assert.ok(code.includes("document.evaluate"));
  assert.ok(code.includes("window.__braveScriptletProbe=true;"));
  assert.doesNotThrow(() => new Function(code));
});

test("Brave cosmetic runtime bounds selector and procedural rule processing", () => {
  const code = buildBraveCosmeticScript({
    hideSelectors: Array.from({ length: 2600 }, (_, index) => ".ad-" + index),
    proceduralActions: Array.from({ length: 1100 }, (_, index) => JSON.stringify({
      selector: [{ type: "css-selector", arg: ".ad-" + index }]
    }))
  });
  assert.ok(code.includes(".ad-2499{display:none!important"));
  assert.ok(!code.includes(".ad-2500{display:none!important"));
  const encodedRules = code.split("var encodedRules=")[1].split(";")[0];
  assert.ok(encodedRules.includes(".ad-999"));
  assert.ok(!encodedRules.includes(".ad-1000"));
  assert.ok(code.includes("slice(0,5000)"));
  assert.doesNotThrow(() => new Function(code));
});
