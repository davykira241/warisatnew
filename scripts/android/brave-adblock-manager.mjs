const DATABASE_NAME = "warisat-brave-adblock";
const DATABASE_VERSION = 1;
const STORE_NAME = "filter-lists";
const MAX_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 18000;
const PROTECTION_CATEGORIES = Object.freeze(["ads", "trackers"]);
const DEFAULT_OPTIONS = Object.freeze({ ads: true, trackers: true });
const UASSETS = "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/";
const BRAVE_LISTS = "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/";

export const BRAVE_FILTER_LISTS = Object.freeze([
  { name: "uAssets filters", url: UASSETS + "filters.txt", categories: ["ads"], required: true },
  { name: "uAssets general", url: UASSETS + "filters-general.txt", categories: ["ads"] },
  { name: "uAssets badware", url: UASSETS + "badware.txt", categories: ["ads"] },
  { name: "uAssets resource abuse", url: UASSETS + "resource-abuse.txt", categories: ["ads"] },
  { name: "EasyList", url: "https://easylist.to/easylist/easylist.txt", categories: ["ads"], required: true },
  { name: "EasyPrivacy", url: "https://easylist.to/easylist/easyprivacy.txt", categories: ["trackers"], required: true },
  { name: "uAssets privacy", url: UASSETS + "privacy.txt", categories: ["trackers"] },
  { name: "Brave specific", url: BRAVE_LISTS + "brave-specific.txt", categories: ["ads"] },
  { name: "Brave social", url: BRAVE_LISTS + "brave-social.txt", categories: ["ads", "trackers"] },
  { name: "Brave first party", url: BRAVE_LISTS + "brave-firstparty.txt", categories: ["trackers"] },
  { name: "Brave sugarcoat", url: BRAVE_LISTS + "brave-sugarcoat.txt", categories: ["ads"] },
  { name: "Brave cookie specific", url: BRAVE_LISTS + "brave-cookie-specific.txt", categories: ["trackers"] },
  { name: "Brave unbreak", url: "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-unbreak.txt", categories: ["ads", "trackers"] },
  { name: "uAssets unbreak", url: UASSETS + "unbreak.txt", categories: ["ads", "trackers"] },
  { name: "uAssets quick fixes", url: UASSETS + "quick-fixes.txt", categories: ["ads", "trackers"] }
]);

let databasePromise = null;

function normalizeOptions(options = {}) {
  return {
    ads: typeof options.ads === "boolean" ? options.ads : true,
    trackers: typeof options.trackers === "boolean" ? options.trackers : true
  };
}

function openDatabase() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: "url" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB indisponible."));
  }).catch(error => {
    databasePromise = null;
    throw error;
  });
  return databasePromise;
}

async function readCachedLists() {
  try {
    const database = await openDatabase();
    if (!database) return new Map();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readonly");
      const request = transaction.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => {
        const entries = Array.isArray(request.result) ? request.result : [];
        resolve(new Map(entries.filter(x => typeof x?.url === "string" && typeof x?.text === "string").map(x => [x.url, x])));
      };
      request.onerror = () => reject(request.error || new Error("Lecture du cache Brave impossible."));
    });
  } catch (error) {
    console.warn("[WariSat] Cache Brave indisponible :", error);
    return new Map();
  }
}

async function writeCachedList(entry) {
  try {
    const database = await openDatabase();
    if (!database) return;
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.objectStore(STORE_NAME).put(entry);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Écriture du cache Brave impossible."));
      transaction.onabort = () => reject(transaction.error || new Error("Écriture du cache Brave annulée."));
    });
  } catch (error) {
    console.warn("[WariSat] Impossible de conserver une liste Brave hors ligne :", error);
  }
}

async function fetchFilterList(definition) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(definition.url, { cache: "no-store", credentials: "omit", signal: controller.signal });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const text = await response.text();
    if (typeof text !== "string" || text.trim().length < 5) throw new Error("Liste vide ou invalide.");
    return { text, updatedAt: Date.now() };
  } finally {
    clearTimeout(timeout);
  }
}

async function importWasmEngine() {
  const moduleUrl = new URL("./brave-adblock/warisat_brave_adblock.js", import.meta.url);
  const wasmUrl = new URL("./warisat_brave_adblock_bg.wasm", moduleUrl);
  const wasmModule = await import(moduleUrl.href);
  await wasmModule.default(wasmUrl);
  if (typeof wasmModule.BraveAdblockEngine !== "function") throw new Error("Le module Brave WebAssembly ne fournit pas son moteur.");
  return wasmModule.BraveAdblockEngine;
}

function mergeUnique(target, values) {
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value === "string" && value && !target.includes(value)) target.push(value);
  }
}

export class BraveAdblockManager {
  constructor({ onStatusChange = () => {}, EngineConstructor = null } = {}) {
    this.onStatusChange = onStatusChange;
    this.EngineConstructor = EngineConstructor;
    this.ready = false;
    this.loading = null;
    this.error = null;
    this.loadedLists = 0;
    this.failedLists = 0;
    this.updatedAt = null;
    this.blockedRequests = 0;
    this.options = { ...DEFAULT_OPTIONS };
    this.cachedLists = new Map();
    this.engines = { ads: null, trackers: null };
    this.categoryReady = { ads: false, trackers: false };
  }

  getStatus() {
    return {
      ready: this.ready,
      loading: Boolean(this.loading),
      error: this.error,
      engine: "Brave adblock-rust (WASM)",
      loadedLists: this.loadedLists,
      totalLists: BRAVE_FILTER_LISTS.length,
      failedLists: this.failedLists,
      updatedAt: this.updatedAt,
      blockedRequests: this.blockedRequests,
      categoryReady: { ...this.categoryReady },
      activeCategories: { ...this.options }
    };
  }

  async initialize({ refresh = false, options = this.options } = {}) {
    this.options = normalizeOptions(options);
    if (this.ready && !refresh) {
      this.rebuildEngines();
      return this.getStatus();
    }
    if (this.loading) {
      await this.loading;
      this.options = normalizeOptions(options);
      this.rebuildEngines();
      return this.getStatus();
    }
    this.loading = this.initializeEngine(refresh)
      .catch(error => {
        this.ready = false;
        this.error = error?.message || String(error);
        throw error;
      })
      .finally(() => {
        this.loading = null;
        this.onStatusChange(this.getStatus());
      });
    this.onStatusChange(this.getStatus());
    return this.loading;
  }

  async initializeEngine(refresh) {
    this.error = null;
    const cached = await readCachedLists();
    const now = Date.now();
    const pending = BRAVE_FILTER_LISTS.filter(definition => {
      const entry = cached.get(definition.url);
      const stale = !entry || !Number.isFinite(entry.updatedAt) || now - entry.updatedAt > MAX_CACHE_AGE_MS;
      return refresh || stale;
    });
    let failed = 0;
    await Promise.all(pending.map(async definition => {
      try {
        const downloaded = await fetchFilterList(definition);
        const entry = { url: definition.url, name: definition.name, ...downloaded };
        cached.set(definition.url, entry);
        await writeCachedList(entry);
      } catch (error) {
        failed += 1;
        console.warn("[WariSat] Liste Brave indisponible :", definition.name, error?.message || error);
      }
    }));

    this.cachedLists = cached;
    const available = BRAVE_FILTER_LISTS
      .map(definition => cached.get(definition.url))
      .filter(entry => typeof entry?.text === "string" && entry.text.trim().length > 5);
    if (!available.length) throw new Error("Aucune liste Brave/EasyList n’a pu être chargée. Vérifiez la connexion Internet puis réessayez.");

    if (!this.EngineConstructor) this.EngineConstructor = await importWasmEngine();
    this.loadedLists = available.length;
    this.failedLists = failed;
    this.updatedAt = new Date(Math.max(...available.map(entry => entry.updatedAt || 0))).toISOString();
    this.ready = true;
    this.error = null;
    this.rebuildEngines();
    return this.getStatus();
  }

  rebuildEngines() {
    if (!this.ready || !this.EngineConstructor) return;
    const engines = { ads: null, trackers: null };
    const categoryReady = { ads: false, trackers: false };
    for (const category of PROTECTION_CATEGORIES) {
      const texts = BRAVE_FILTER_LISTS
        .filter(definition => definition.categories.includes(category))
        .map(definition => this.cachedLists.get(definition.url)?.text)
        .filter(text => typeof text === "string" && text.trim().length > 5);
      if (texts.length) {
        engines[category] = new this.EngineConstructor(texts.join("\n"));
        categoryReady[category] = true;
      }
    }
    this.engines = engines;
    this.categoryReady = categoryReady;
  }

  setOptions(options = {}) {
    this.options = normalizeOptions({ ...this.options, ...options });
    this.rebuildEngines();
    this.onStatusChange(this.getStatus());
    return this.getStatus();
  }

  check(url, sourceUrl, requestType, method, options = this.options) {
    if (!this.ready) return null;
    const active = normalizeOptions(options);
    let rewrittenUrl = null;
    for (const category of PROTECTION_CATEGORIES) {
      if (!active[category]) continue;
      const engine = this.engines[category];
      if (!engine) continue;
      try {
        const result = engine.check(url, sourceUrl || "", requestType || "other", method || "GET");
        if (result?.shouldBlock) return result;
        if (result?.rewrittenUrl) rewrittenUrl = result.rewrittenUrl;
      } catch (error) {
        console.warn("[WariSat] Vérification Brave impossible (" + category + ") :", error);
      }
    }
    return { shouldBlock: false, rewrittenUrl, error: null };
  }

  cosmeticResources(url, options = this.options) {
    if (!this.ready || !url) return null;
    const active = normalizeOptions(options);
    const combined = { hideSelectors: [], proceduralActions: [], exceptions: [], injectedScript: "", generichide: false };
    for (const category of PROTECTION_CATEGORIES) {
      if (!active[category]) continue;
      const engine = this.engines[category];
      if (!engine) continue;
      try {
        const resources = engine.cosmetic_resources(url);
        mergeUnique(combined.hideSelectors, resources?.hideSelectors);
        mergeUnique(combined.proceduralActions, resources?.proceduralActions);
        mergeUnique(combined.exceptions, resources?.exceptions);
        if (resources?.injectedScript) combined.injectedScript += resources.injectedScript + "\n";
        combined.generichide = combined.generichide || Boolean(resources?.generichide);
      } catch (error) {
        console.warn("[WariSat] Filtres cosmétiques Brave indisponibles (" + category + ") :", error);
      }
    }
    return combined;
  }

  hiddenClassIdSelectors(classes, ids, exceptions, options = this.options) {
    if (!this.ready) return [];
    const active = normalizeOptions(options);
    const result = [];
    for (const category of PROTECTION_CATEGORIES) {
      if (!active[category]) continue;
      const engine = this.engines[category];
      if (!engine) continue;
      try {
        mergeUnique(result, engine.hidden_class_id_selectors(classes, ids, exceptions));
      } catch (error) {
        console.warn("[WariSat] Sélecteurs cosmétiques génériques indisponibles (" + category + ") :", error);
      }
    }
    return result;
  }

  recordBlockedRequest() {
    this.blockedRequests += 1;
  }
}
