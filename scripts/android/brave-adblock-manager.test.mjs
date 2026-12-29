import test from "node:test";
import assert from "node:assert/strict";
import { BraveAdblockManager, BRAVE_FILTER_LISTS, BRAVE_RESOURCES_URL } from "./brave-adblock-manager.mjs";
import { classifyAndroidPopup } from "./popup-policy.mjs";

class MemoryIndexedDB {
  constructor() {
    this.records = new Map();
    this.objectStoreNames = { contains: name => name === "filter-lists" };
  }
  open() {
    const request = {};
    queueMicrotask(() => {
      request.result = {
        objectStoreNames: this.objectStoreNames,
        createObjectStore: () => {},
        transaction: () => {
          const transaction = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              getAll: () => {
                const result = { result: [] };
                queueMicrotask(() => {
                  result.result = [...this.records.values()];
                  result.onsuccess?.();
                });
                return result;
              },
              put: entry => {
                this.records.set(entry.url, entry);
                queueMicrotask(() => transaction.oncomplete?.());
              }
            })
          };
          return transaction;
        }
      };
      request.onsuccess?.();
    });
    return request;
  }
}

class FakeNativeBrave {
  setProtectionOptions(ads, trackers) {
    this.options = { ads, trackers };
  }

  release() {
    this.released = true;
    this.closed = false;
    this.options = { ads: false, trackers: false };
  }

  close() {
    this.closed = true;
  }

  initialize(adsFilters, trackerFilters, resourcesJson) {
    this.closed = false;
    this.released = false;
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
  const primaryEasyList = "https://easylist.to/easylist/easylist.txt";
  const mirrorEasyList = "https://raw.githubusercontent.com/easylist/easylist/gh-pages/easylist.txt";
  let mirrorRequested = false;
  globalThis.fetch = async url => {
    const requested = String(url);
    if (requested === primaryEasyList) {
      return {
        ok: true,
        status: 200,
        text: async () => "<!doctype html><html><body>Temporary gateway page</body></html>"
      };
    }
    if (requested === mirrorEasyList) mirrorRequested = true;
    return {
      ok: true,
      text: async () => requested.includes(BRAVE_RESOURCES_URL)
        ? "[]"
        : (requested === mirrorEasyList ? "||easylist.to/easylist/easylist.txt^" : requested)
    };
  };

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
    assert.equal(mirrorRequested, true, "EasyList must fall back to its official GitHub mirror");
    assert.equal(
      status.loadedListSources.find(entry => entry.name === "EasyList")?.sourceUrl,
      mirrorEasyList
    );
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

test("Android retries incomplete filter lists through the jsDelivr mirror and loads the full catalog", async () => {
  const originalFetch = globalThis.fetch;
  const rawList = "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters-2020.txt";
  const cdnMirror = "https://cdn.jsdelivr.net/gh/uBlockOrigin/uAssets@master/filters/filters-2020.txt";
  let mirrorRequested = false;
  globalThis.fetch = async url => {
    const requested = String(url);
    if (requested === rawList) {
      return { ok: true, status: 200, text: async () => "! stale placeholder with no filter rules\\n! retry from mirror" };
    }
    if (requested === cdnMirror) {
      mirrorRequested = true;
      return { ok: true, status: 200, text: async () => "||cdn-mirror.example^" };
    }
    return {
      ok: true,
      status: 200,
      text: async () => requested === BRAVE_RESOURCES_URL ? "[]" : requested
    };
  };

  try {
    const manager = new BraveAdblockManager({ nativeBridge: new FakeNativeBrave() });
    const status = await manager.initialize({ options: { ads: true, trackers: true } });
    assert.equal(status.ready, true);
    assert.equal(status.loadedLists, BRAVE_FILTER_LISTS.length);
    assert.equal(status.failedLists, 0);
    assert.equal(mirrorRequested, true);
    assert.equal(
      status.loadedListSources.find(entry => entry.name === "uAssets filters 2020")?.sourceUrl,
      cdnMirror
    );
    assert.equal(
      BRAVE_FILTER_LISTS.find(entry => entry.name === "Brave unbreak")?.url,
      "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-unbreak.txt"
    );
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

test("Android TV réutilise les listes Brave persistées au lancement suivant sans nouveau téléchargement", async () => {
  const originalFetch = globalThis.fetch;
  const originalIndexedDB = globalThis.indexedDB;
  const database = new MemoryIndexedDB();
  globalThis.indexedDB = database;
  let networkCalls = 0;
  globalThis.fetch = async url => {
    networkCalls += 1;
    return {
      ok: true,
      text: async () => {
        const requested = String(url);
        if (requested.includes(BRAVE_RESOURCES_URL)) return '[{"name":"cached-resource"}]';
        if (requested.includes("easylist.to/easylist/easylist.txt")) return "||easylist.to/easylist/easylist.txt^";
        if (requested.includes("easylist.to/easylist/easyprivacy.txt")) return "||easylist.to/easylist/easyprivacy.txt^";
        return "||cached.example^";
      }
    };
  };
  try {
    const first = new BraveAdblockManager({
      nativeBridge: new FakeNativeBrave(),
      fetchConcurrency: 2,
      deferStaleRefresh: true
    });
    await first.initialize();
    assert.equal(first.getStatus().ready, true);
    assert.equal(database.records.size, BRAVE_FILTER_LISTS.length + 1);
    const initialNetworkCalls = networkCalls;
    assert.ok(initialNetworkCalls > 0);

    const second = new BraveAdblockManager({
      nativeBridge: new FakeNativeBrave(),
      fetchConcurrency: 2,
      deferStaleRefresh: true
    });
    await second.initialize();
    assert.equal(second.getStatus().ready, true);
    assert.equal(second.getStatus().cacheMode, "fresh-local");
    assert.equal(networkCalls, initialNetworkCalls);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalIndexedDB === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = originalIndexedDB;
  }
});


test("Android TV libère le moteur Brave et désactive les catégories en quittant Films", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => ({
    ok: true,
    text: async () => String(url).includes(BRAVE_RESOURCES_URL) ? "[]" : String(url)
  });
  try {
    const nativeBridge = new FakeNativeBrave();
    const manager = new BraveAdblockManager({ nativeBridge });
    await manager.initialize({ options: { ads: true, trackers: true } });
    assert.equal(manager.getStatus().ready, true);
    assert.deepEqual(nativeBridge.options, { ads: true, trackers: true });

    await manager.release();
    assert.equal(nativeBridge.released, true);
    assert.equal(nativeBridge.closed, false, "release must keep the native request-interceptor object attached");
    assert.deepEqual(nativeBridge.options, { ads: false, trackers: false });
    assert.equal(manager.getStatus().ready, false);
    assert.equal(manager.getStatus().loadedLists, 0);
    assert.equal(manager.getStatus().cacheMode, "inactive");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
