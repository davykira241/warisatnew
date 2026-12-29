import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBraveCosmeticScript,
  buildBraveGenericCosmeticScript
} from "./brave-cosmetic-runtime.mjs";

test("Brave runtime injects native CSS, procedural actions, exceptions and scriptlets", () => {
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
    ],
    exceptions: ["publisher.example##.keep"],
    injectedScript: "window.__braveScriptletProbe=true;"
  });

  assert.ok(code.includes(".advert"));
  assert.ok(code.includes("var encodedRules"));
  assert.ok(code.includes('case "has-text"'));
  assert.ok(code.includes('case "remove"'));
  assert.ok(code.includes("MutationObserver"));
  assert.ok(code.includes("warisatBraveDomInventory"));
  assert.ok(code.includes("window.__braveScriptletProbe=true;"));
  assert.doesNotThrow(() => new Function(code));
});

test("Brave procedural runtime handles desktop-compatible selector operators and actions", () => {
  const code = buildBraveCosmeticScript({
    proceduralActions: [
      JSON.stringify({ selector: [{ type: "css-selector", arg: ".a" }, { type: "matches-attr", arg: "data-ad^=true" }], action: { type: "style", arg: "opacity:0!important" } }),
      JSON.stringify({ selector: [{ type: "css-selector", arg: ".b" }, { type: "matches-css-before", arg: "content: ad" }], action: { type: "remove-attr", arg: "onclick" } }),
      JSON.stringify({ selector: [{ type: "xpath", arg: "//div[@class='sponsor']" }], action: { type: "remove-class", arg: "sponsor" } }),
      JSON.stringify({ selector: [{ type: "css-selector", arg: ".c" }, { type: "upward", arg: "2" }], action: { type: "remove" } })
    ]
  });

  assert.ok(code.includes('case "matches-attr"'));
  assert.ok(code.includes('case "matches-css-before"'));
  assert.ok(code.includes('operator.type === "xpath"'));
  assert.ok(code.includes("document.evaluate"));
  assert.ok(code.includes('case "upward"'));
  assert.ok(code.includes('case "remove-attr"'));
  assert.ok(code.includes('case "remove-class"'));
  assert.doesNotThrow(() => new Function(code));
});

test("Brave runtime bounds native cosmetic resources and generic selectors", () => {
  const code = buildBraveCosmeticScript({
    hideSelectors: Array.from({ length: 3200 }, (_, index) => ".ad-" + index),
    proceduralActions: Array.from({ length: 1100 }, (_, index) => JSON.stringify({
      selector: [{ type: "css-selector", arg: ".ad-" + index }]
    }))
  });
  const encodedRules = code.split("var encodedRules = ")[1].split(";")[0];
  assert.ok(code.includes(".ad-2999"));
  assert.ok(!code.includes(".ad-3000"));
  assert.ok(encodedRules.includes(".ad-999"));
  assert.ok(!encodedRules.includes(".ad-1000"));
  assert.doesNotThrow(() => new Function(code));

  const generic = buildBraveGenericCosmeticScript([".generic-ad", "#sponsor"]);
  assert.ok(generic.includes(".generic-ad"));
  assert.ok(generic.includes("warisat-brave-generic-cosmetic-filters"));
  assert.doesNotThrow(() => new Function(generic));
});

test("Brave runtime batches DOM work and bounds inventory on low-memory TVs", () => {
  const code = buildBraveCosmeticScript({
    proceduralActions: [JSON.stringify({
      selector: [{ type: "css-selector", arg: ".sponsor" }],
      action: { type: "remove" }
    })]
  }, { lowMemory: true });

  assert.ok(code.includes("var lowMemoryMode = true;"));
  assert.ok(code.includes("var inventoryNodeLimit = 2000;"));
  assert.ok(code.includes("var inventoryDelayMs = 1200;"));
  assert.ok(code.includes("var mutationWorkDelayMs = 450;"));
  assert.ok(code.includes("function scheduleMutationWork()"));
  assert.ok(code.includes("scheduleMutationWork();"));
  assert.doesNotThrow(() => new Function(code));
});


test("Brave critical-memory mode sharply reduces cosmetic DOM work without changing native request filtering", () => {
  const code = buildBraveCosmeticScript({
    hideSelectors: [".important-ad-slot"],
    proceduralActions: Array.from({ length: 700 }, (_, index) => JSON.stringify({
      selector: [{ type: "css-selector", arg: ".ad-" + index }]
    }))
  }, { lowMemory: true, criticalMemory: true });

  const encodedRules = code.split("var encodedRules = ")[1].split(";")[0];
  assert.ok(code.includes(".important-ad-slot"));
  assert.ok(code.includes("var criticalMemoryMode = true;"));
  assert.ok(code.includes("var inventoryNodeLimit = 800;"));
  assert.ok(code.includes("var inventoryDelayMs = 1800;"));
  assert.ok(code.includes("var mutationWorkDelayMs = 900;"));
  assert.ok(encodedRules.includes(".ad-499"));
  assert.ok(!encodedRules.includes(".ad-500"));
  assert.doesNotThrow(() => new Function(code));
});
