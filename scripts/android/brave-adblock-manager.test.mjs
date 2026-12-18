import test from "node:test";
import assert from "node:assert/strict";
import { BraveAdblockManager, BRAVE_FILTER_LISTS, BRAVE_RESOURCES_URL } from "./brave-adblock-manager.mjs";
import { classifyAndroidPopup } from "./popup-policy.mjs";

class FakeNativeBrave {
  initialize(adsFilters, trackerFilters, resourcesJson) {
    this.filters = { ads: JSON.parse(adsFilters), trackers: JSON.parse(trackerFilters) };
    this.resources = JSON.parse(resourcesJson);
    return JSON.stringify({
      ready: true,
      categoryReady: {
        ads: this.filters.ads.some(value => value.includes("easylist.to/easylist/easylist.txt")),
        trackers: this.filters.trackers.some(value => value.includes("easylist.to/easylist/easyprivacy.txt"))
      }
    });
  }

  check(category, url) {
    const marker = category === "ads" ? "easylist.txt" : "easyprivacy.txt";
    return JSON.stringify({
      shouldBlock: url.includes(category === "ads" ? "ad-resource.example" : "tracker-resource.example")
        && this.filters[category].some(value => value.includes(marker)),
      rewrittenUrl: null,
      error: null
    });
  }

  cosmeticResources(category) {
    return JSON.stringify({
      hideSelectors: category === "ads" ? [".native-ad-slot"] : [],
      proceduralActions: [],
      exceptions: [],
      injectedScript: "",
      generichide: false
    });
  }

  hiddenClassIdSelectors() {
    return "[]";
  }
}

test("Android uses the native Brave engine and keeps ads and trackers independently configurable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => ({
    ok: true,
    text: async () => String(url).includes(BRAVE_RESOURCES_URL) ? "[]" : String(url)
  });

  try {
    const nativeBridge = new FakeNativeBrave();
    const manager = new BraveAdblockManager({ nativeBridge });
    await manager.initialize({ options: { ads: true, trackers: true } });

    let status = manager.getStatus();
    assert.equal(status.ready, true);
    assert.equal(status.engine, "Brave adblock-rust (Android JNI native)");
    assert.equal(status.categoryReady.ads, true);
    assert.equal(status.categoryReady.trackers, true);
    assert.equal(status.loadedLists, BRAVE_FILTER_LISTS.length);
    assert.equal(nativeBridge.resources.length, 0);

    let result = manager.check(
      "https://ad-resource.example/banner.js",
      "https://site.example/",
      "script",
      "GET",
      { ads: true, trackers: false }
    );
    assert.equal(result.shouldBlock, true);

    result = manager.check(
      "https://tracker-resource.example/pixel.js",
      "https://site.example/",
      "image",
      "GET",
      { ads: true, trackers: false }
    );
    assert.equal(result.shouldBlock, false);

    const cosmetic = manager.cosmeticResources("https://site.example/");
    assert.ok(cosmetic.hideSelectors.includes(".native-ad-slot"));

    manager.setOptions({ ads: false, trackers: true });
    result = manager.check(
      "https://ad-resource.example/banner.js",
      "https://site.example/",
      "script",
      "GET"
    );
    assert.equal(result.shouldBlock, false);

    result = manager.check(
      "https://tracker-resource.example/pixel.js",
      "https://site.example/",
      "image",
      "GET"
    );
    assert.equal(result.shouldBlock, true);

    status = manager.getStatus();
    assert.deepEqual(status.activeCategories, { ads: false, trackers: true });
    assert.equal(classifyAndroidPopup("https://popads.net/offer", "https://site.example/", { enabled: true }).action, "block");
    assert.equal(classifyAndroidPopup("https://popads.net/offer", "https://site.example/", { enabled: false }).action, "allow-in-app");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Android refuses to claim Brave is ready when the JNI bridge is missing", async () => {
  const manager = new BraveAdblockManager({ nativeBridge: null });
  await assert.rejects(manager.initialize(), /pont JNI/);
  assert.equal(manager.getStatus().ready, false);
});

test("Android TV à mémoire limitée plafonne le téléchargement simultané des listes Brave", async () => {
  const originalFetch = globalThis.fetch;
  let active = 0;
  let maximumActive = 0;
  globalThis.fetch = async url => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, 4));
    active -= 1;
    return {
      ok: true,
      text: async () => String(url).includes(BRAVE_RESOURCES_URL) ? "[]" : String(url)
    };
  };
  try {
    const manager = new BraveAdblockManager({
      nativeBridge: new FakeNativeBrave(),
      fetchConcurrency: () => 2
    });
    await manager.initialize({ options: { ads: true, trackers: true } });
    assert.ok(maximumActive <= 2, `Concurrence mesurée : ${maximumActive}`);
    assert.equal(manager.getStatus().ready, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
