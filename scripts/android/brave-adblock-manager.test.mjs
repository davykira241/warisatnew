import test from "node:test";
import assert from "node:assert/strict";
import { BraveAdblockManager } from "./brave-adblock-manager.mjs";
import { classifyAndroidPopup } from "./popup-policy.mjs";

class FakeBraveEngine {
  constructor(filterText) {
    this.filterText = filterText;
  }

  check(url) {
    const isAdResource = url.includes("ad-resource.example");
    const isTrackerResource = url.includes("tracker-resource.example");
    const hasAdLists = this.filterText.includes("easylist.to/easylist/easylist.txt");
    const hasTrackerLists = this.filterText.includes("easylist.to/easylist/easyprivacy.txt");
    return {
      shouldBlock: (isAdResource && hasAdLists) || (isTrackerResource && hasTrackerLists),
      rewrittenUrl: null,
      error: null
    };
  }

  cosmetic_resources() {
    return {
      hideSelectors: [],
      proceduralActions: [],
      exceptions: [],
      injectedScript: "",
      generichide: false
    };
  }

  hidden_class_id_selectors() {
    return [];
  }
}

test("Brave ad and tracker engines can be enabled independently", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => ({
    ok: true,
    text: async () => String(url)
  });

  try {
    const manager = new BraveAdblockManager({ EngineConstructor: FakeBraveEngine });
    await manager.initialize({ options: { ads: true, trackers: true } });

    let status = manager.getStatus();
    assert.equal(status.ready, true);
    assert.equal(status.categoryReady.ads, true);
    assert.equal(status.categoryReady.trackers, true);

    let result = manager.check(
      "https://ad-resource.example/banner.js",
      "https://site.example/",
      "script",
      "GET",
      { ads: true, trackers: false }
    );
    assert.equal(result.shouldBlock, true, "ads must be blocked when the ad category is on");

    result = manager.check(
      "https://tracker-resource.example/pixel.js",
      "https://site.example/",
      "image",
      "GET",
      { ads: true, trackers: false }
    );
    assert.equal(result.shouldBlock, false, "trackers must remain allowed when the tracker category is off");

    manager.setOptions({ ads: false, trackers: true });
    result = manager.check(
      "https://ad-resource.example/banner.js",
      "https://site.example/",
      "script",
      "GET"
    );
    assert.equal(result.shouldBlock, false, "ads must remain allowed when the ad category is off");

    result = manager.check(
      "https://tracker-resource.example/pixel.js",
      "https://site.example/",
      "image",
      "GET"
    );
    assert.equal(result.shouldBlock, true, "trackers must be blocked when the tracker category is on");

    status = manager.getStatus();
    assert.deepEqual(status.activeCategories, { ads: false, trackers: true });

    assert.equal(classifyAndroidPopup("https://popads.net/offer", "https://site.example/", { enabled: true }).action, "block");
    assert.equal(classifyAndroidPopup("https://popads.net/offer", "https://site.example/", { enabled: false }).action, "allow-in-app");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
