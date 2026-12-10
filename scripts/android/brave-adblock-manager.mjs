const DATABASE_NAME = "warisat-brave-adblock";
const DATABASE_VERSION = 1;
const STORE_NAME = "filter-lists";
const MAX_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 18000;

const UASSETS = "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/";
const BRAVE_LISTS = "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-lists/";

export const BRAVE_FILTER_LISTS = Object.freeze([
  { name: "uAssets filters", url: UASSETS + "filters.txt", required: true },
  { name: "uAssets general", url: UASSETS + "filters-general.txt" },
  { name: "uAssets badware", url: UASSETS + "badware.txt" },
  { name: "uAssets resource abuse", url: UASSETS + "resource-abuse.txt" },
  { name: "EasyList", url: "https://easylist.to/easylist/easylist.txt", required: true },
  { name: "EasyPrivacy", url: "https://easylist.to/easylist/easyprivacy.txt" },
  { name: "uAssets privacy", url: UASSETS + "privacy.txt" },
  { name: "Brave specific", url: BRAVE_LISTS + "brave-specific.txt" },
  { name: "Brave social", url: BRAVE_LISTS + "brave-social.txt" },
  { name: "Brave first party", url: BRAVE_LISTS + "brave-firstparty.txt" },
  { name: "Brave sugarcoat", url: BRAVE_LISTS + "brave-sugarcoat.txt" },
  { name: "Brave cookie specific", url: BRAVE_LISTS + "brave-cookie-specific.txt" },
  { name: "Brave unbreak", url: "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-unbreak.txt" },
  { name: "uAssets unbreak", url: UASSETS + "unbreak.txt" },
  { name: "uAssets quick fixes", url: UASSETS + "quick-fixes.txt" }
]);

let databasePromise = null;

function openDatabase() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "url" });
      }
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
        resolve(new Map(entries
          .filter(entry => typeof entry?.url === "string" && typeof entry?.text === "string")
          .map(entry => [entry.url, entry])));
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
    const response = await fetch(definition.url, {
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const text = await response.text();
    if (typeof text !== "string" || text.trim().length < 5) {
      throw new Error("Liste vide ou invalide.");
    }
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
  if (typeof wasmModule.BraveAdblockEngine !== "function") {
    throw new Error("Le module Brave WebAssembly ne fournit pas son moteur.");
  }
  return wasmModule.BraveAdblockEngine;
}

export class BraveAdblockManager {
  constructor({ onStatusChange = () => {} } = {}) {
    this.onStatusChange = onStatusChange;
    this.engine = null;
    this.ready = false;
    this.loading = null;
    this.error = null;
    this.loadedLists = 0;
    this.failedLists = 0;
    this.updatedAt = null;
    this.blockedRequests = 0;
    this.EngineConstructor = null;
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
      blockedRequests: this.blockedRequests
    };
  }

  async initialize({ refresh = false } = {}) {
    if (this.ready && !refresh) return this.getStatus();
    if (this.loading) return this.loading;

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

    const available = BRAVE_FILTER_LISTS
      .map(definition => cached.get(definition.url))
      .filter(entry => typeof entry?.text === "string" && entry.text.trim().length > 5);

    const hasCoreList = BRAVE_FILTER_LISTS
      .filter(definition => definition.required)
      .some(definition => cached.has(definition.url));
    if (!hasCoreList || available.length === 0) {
      throw new Error("Aucune liste principale Brave/EasyList n’a pu être chargée. Vérifiez la connexion Internet puis réessayez.");
    }

    const filterText = available.map(entry => entry.text).join("\n");
    if (!this.EngineConstructor) this.EngineConstructor = await importWasmEngine();
    this.engine = new this.EngineConstructor(filterText);
    this.loadedLists = available.length;
    this.failedLists = failed;
    this.updatedAt = new Date(Math.max(...available.map(entry => entry.updatedAt || 0))).toISOString();
    this.ready = true;
    this.error = null;
    return this.getStatus();
  }

  check(url, sourceUrl, requestType, method) {
    if (!this.ready || !this.engine) return null;
    try {
      return this.engine.check(url, sourceUrl || "", requestType || "other", method || "GET");
    } catch (error) {
      console.warn("[WariSat] Vérification Brave impossible :", error);
      return null;
    }
  }

  cosmeticResources(url) {
    if (!this.ready || !this.engine || !url) return null;
    try {
      return this.engine.cosmetic_resources(url);
    } catch (error) {
      console.warn("[WariSat] Filtres cosmétiques Brave indisponibles :", error);
      return null;
    }
  }

  hiddenClassIdSelectors(classes, ids, exceptions) {
    if (!this.ready || !this.engine) return [];
    try {
      const result = this.engine.hidden_class_id_selectors(classes, ids, exceptions);
      return Array.isArray(result) ? result : [];
    } catch (error) {
      console.warn("[WariSat] Sélecteurs cosmétiques génériques indisponibles :", error);
      return [];
    }
  }

  recordBlockedRequest() {
    this.blockedRequests += 1;
  }
}
