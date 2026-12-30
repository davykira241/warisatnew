const DATABASE_NAME = "warisat-brave-adblock";
const DATABASE_VERSION = 1;
const STORE_NAME = "filter-lists";
const MAX_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 22000;
const FETCH_RETRIES = 2;
const FETCH_CONCURRENCY = 6;
const PROTECTION_CATEGORIES = Object.freeze(["ads", "trackers"]);
const DEFAULT_OPTIONS = Object.freeze({ ads: true, trackers: true });
const UASSETS = "https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/";
const BRAVE_LISTS = "https://raw.githubusercontent.com/brave/adblock-lists/master/";
const EASYLIST_MIRROR = "https://raw.githubusercontent.com/easylist/easylist/gh-pages/easylist.txt";
const EASYPRIVACY_MIRROR = "https://raw.githubusercontent.com/easylist/easylist/gh-pages/easyprivacy.txt";
const REQUIRED_BY_CATEGORY = Object.freeze({
  ads: Object.freeze([UASSETS + "filters.txt", "https://easylist.to/easylist/easylist.txt"]),
  trackers: Object.freeze(["https://easylist.to/easylist/easyprivacy.txt", UASSETS + "privacy.txt"])
});
export const BRAVE_RESOURCES_URL = "https://raw.githubusercontent.com/brave/adblock-resources/master/dist/resources.json";

export const BRAVE_FILTER_LISTS = Object.freeze([
  { name: "uAssets filters", url: UASSETS + "filters.txt", categories: ["ads"], required: true },
  { name: "uAssets filters 2022", url: UASSETS + "filters-2022.txt", categories: ["ads"] },
  { name: "uAssets filters 2023", url: UASSETS + "filters-2023.txt", categories: ["ads"] },
  { name: "uAssets filters 2024", url: UASSETS + "filters-2024.txt", categories: ["ads"] },
  { name: "uAssets filters 2025", url: UASSETS + "filters-2025.txt", categories: ["ads"] },
  { name: "uAssets filters 2026", url: UASSETS + "filters-2026.txt", categories: ["ads"] },
  { name: "uAssets general", url: UASSETS + "filters-general.txt", categories: ["ads"] },
  { name: "uAssets badware", url: UASSETS + "badware.txt", categories: ["ads"] },
  { name: "uAssets resource abuse", url: UASSETS + "resource-abuse.txt", categories: ["ads"] },
  { name: "uAssets unbreak", url: UASSETS + "unbreak.txt", categories: ["ads"] },
  { name: "uAssets quick fixes", url: UASSETS + "quick-fixes.txt", categories: ["ads"] },
  { name: "uAssets link shorteners", url: UASSETS + "ubo-link-shorteners.txt", categories: ["ads"] },
  { name: "EasyList", url: "https://easylist.to/easylist/easylist.txt", fallbackUrls: [EASYLIST_MIRROR], categories: ["ads"], required: true },
  { name: "URLHaus", url: "https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-agh-online.txt", categories: ["ads"] },
  { name: "uAssets mobile filters", url: UASSETS + "filters-mobile.txt", categories: ["ads"] },
  { name: "Brave specific", url: BRAVE_LISTS + "brave-lists/brave-specific.txt", categories: ["ads"] },
  { name: "Brave social", url: BRAVE_LISTS + "brave-lists/brave-social.txt", categories: ["ads"] },
  { name: "Brave first-party CNAME", url: BRAVE_LISTS + "brave-lists/brave-firstparty-cname.txt", categories: ["trackers"] },
  { name: "Brave first party", url: BRAVE_LISTS + "brave-lists/brave-firstparty.txt", categories: ["ads"] },
  { name: "Brave first party regional", url: BRAVE_LISTS + "brave-lists/brave-firstparty-regional.txt", categories: ["ads"] },
  { name: "Brave Android-specific", url: BRAVE_LISTS + "brave-lists/brave-android-specific.txt", categories: ["ads"] },
  { name: "Brave unbreak", url: "https://raw.githubusercontent.com/brave/adblock-lists/master/brave-unbreak.txt", categories: ["ads"] },
  { name: "Brave sugarcoat", url: BRAVE_LISTS + "brave-lists/brave-sugarcoat.txt", categories: ["ads"] },
  { name: "Fanboy cookie monster", url: "https://secure.fanboy.co.nz/fanboy-cookiemonster_ubo.txt", categories: ["ads"] },
  { name: "uAssets cookie annoyances", url: UASSETS + "annoyances-cookies.txt", categories: ["ads"] },
  { name: "Brave cookie specific", url: BRAVE_LISTS + "brave-lists/brave-cookie-specific.txt", categories: ["ads"] },
  { name: "Brave cookie exceptions", url: BRAVE_LISTS + "brave-lists/brave-cookie-notice-blocker-exceptions.txt", categories: ["ads"] },
  { name: "Fanboy mobile notifications", url: "https://secure.fanboy.co.nz/fanboy-mobile-notifications.txt", categories: ["ads"] },
  { name: "AdGuard annoyances", url: "https://filters.adtidy.org/extension/ublock/filters/16.txt", categories: ["ads"] },
  { name: "EasyPrivacy", url: "https://easylist.to/easylist/easyprivacy.txt", fallbackUrls: [EASYPRIVACY_MIRROR], categories: ["trackers"], required: true },
  { name: "uAssets privacy", url: UASSETS + "privacy.txt", categories: ["trackers"], required: true }
]);

let databasePromise = null;

function normalizeOptions(options = {}) {
  return {
    ads: typeof options.ads === "boolean" ? options.ads : true,
    trackers: typeof options.trackers === "boolean" ? options.trackers : true
  };
}

function getNativeBridge() {
  return globalThis.WarisatNativeAdblock || globalThis.window?.WarisatNativeAdblock || null;
}

function parseBridgeResult(value, fallback = null) {
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value && typeof value === "object" ? value : fallback;
}

function isUsableFilterListText(value) {
  if (typeof value !== "string" || value.trim().length < 5) return false;
  return value.split(/\r?\n/).some(line => {
    const candidate = line.trim();
    return candidate.length > 0 && !candidate.startsWith("!") && !candidate.startsWith("[");
  });
}

function isValidResourcesText(value) {
  try { return Array.isArray(JSON.parse(String(value || ""))); }
  catch { return false; }
}

function jsDelivrFallback(url) {
  const match = String(url || "").match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) return null;
  return "https://cdn.jsdelivr.net/gh/" + match[1] + "/" + match[2] + "@" + match[3] + "/" + match[4];
}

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
      const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
      request.onsuccess = () => {
        const entries = Array.isArray(request.result) ? request.result : [];
        resolve(new Map(entries.filter(entry =>
          typeof entry?.url === "string" &&
          (entry.url === BRAVE_RESOURCES_URL
            ? isValidResourcesText(entry.text)
            : isUsableFilterListText(entry.text))
        ).map(entry => [entry.url, entry])));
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

async function fetchText(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const text = await response.text();
    if (typeof text !== "string" || text.trim().length < 5) {
      throw new Error("Ressource vide ou invalide.");
    }
    if (/^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(text)) {
      throw new Error("Le serveur a renvoyé une page HTML au lieu d'une liste de filtres.");
    }
    return { text, updatedAt: Date.now() };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchTextWithRetry(url) {
  let lastError = null;
  for (let attempt = 0; attempt <= FETCH_RETRIES; attempt += 1) {
    try {
      return await fetchText(url);
    } catch (error) {
      lastError = error;
      if (attempt < FETCH_RETRIES) {
        await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
      }
    }
  }
  throw lastError || new Error("Téléchargement de la liste impossible.");
}

async function fetchDefinitionWithFallback(definition) {
  const explicitFallbacks = Array.isArray(definition.fallbackUrls) ? definition.fallbackUrls : [];
  const urls = [...new Set([
    definition.url,
    ...explicitFallbacks,
    jsDelivrFallback(definition.url),
    ...explicitFallbacks.map(jsDelivrFallback)
  ].filter(Boolean))];
  const failures = [];
  for (const url of urls) {
    try {
      const downloaded = await fetchTextWithRetry(url);
      const valid = definition.resources
        ? isValidResourcesText(downloaded.text)
        : isUsableFilterListText(downloaded.text);
      if (!valid) throw new Error("Contenu de filtre vide, incomplet ou invalide.");
      return { ...downloaded, sourceUrl: url };
    } catch (error) {
      failures.push(url + ": " + (error?.message || String(error)));
    }
  }
  throw new Error(failures.join(" | ") || "Téléchargement de la liste impossible.");
}

function mergeUnique(target, values) {
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value === "string" && value && !target.includes(value)) target.push(value);
  }
}

export class BraveAdblockManager {
  constructor({
    onStatusChange = () => {},
    nativeBridge = null,
    fetchConcurrency = FETCH_CONCURRENCY,
    deferStaleRefresh = false
  } = {}) {
    this.onStatusChange = onStatusChange;
    this.nativeBridge = nativeBridge;
    this.fetchConcurrency = fetchConcurrency;
    this.deferStaleRefresh = deferStaleRefresh;
    this.ready = false;
    this.loading = null;
    this.error = null;
    this.loadedLists = 0;
    this.loadedListSources = [];
    this.failedLists = 0;
    this.failedListDetails = [];
    this.missingLists = [];
    this.refreshFailedLists = [];
    this.resourcesError = null;
    this.updatedAt = null;
    this.blockedRequests = 0;
    this.options = { ...DEFAULT_OPTIONS };
    this.cachedLists = new Map();
    this.categoryReady = { ads: false, trackers: false };
    this.resourcesReady = false;
    this.cacheMode = "empty";
    this.cacheEntries = 0;
    this.refreshingInBackground = false;
  }

  bridge() {
    return this.nativeBridge || getNativeBridge();
  }

  getDnsAiStatus() {
    try {
      const native = this.bridge();
      if (native && typeof native.getDnsAiStatus === "function") {
        return parseBridgeResult(native.getDnsAiStatus(), null);
      }
    } catch (error) {
      return { enabled: false, error: error?.message || String(error) };
    }
    return null;
  }

  allowDnsDomain(domain) {
    const native = this.bridge();
    if (!native || typeof native.allowDnsDomain !== "function") {
      throw new Error("La gestion de la liste DNS adaptative n’est pas disponible.");
    }
    if (!native.allowDnsDomain(String(domain || ""))) {
      throw new Error("Le domaine est invalide ou ne peut pas être modifié.");
    }
    return this.getStatus();
  }

  getStatus() {
    let blockedRequests = this.blockedRequests;
    let inspectedRequests = 0;
    try {
      const native = this.bridge();
      if (native && typeof native.getInspectedRequests === "function") {
        inspectedRequests = Number(native.getInspectedRequests()) || 0;
      }
      if (native && typeof native.getBlockedRequests === "function") {
        blockedRequests = Number(native.getBlockedRequests()) || 0;
      }
    } catch {}
    return {
      ready: this.ready,
      loading: Boolean(this.loading),
      error: this.error,
      engine: "Brave adblock-rust (Android JNI native)",
      loadedLists: this.loadedLists,
      loadedListSources: this.loadedListSources.map(entry => ({ ...entry })),
      totalLists: BRAVE_FILTER_LISTS.length,
      failedLists: this.failedLists,
      failedListDetails: this.failedListDetails.map(entry => ({ ...entry })),
      missingLists: [...this.missingLists],
      refreshFailedLists: [...this.refreshFailedLists],
      resourcesError: this.resourcesError,
      updatedAt: this.updatedAt,
      inspectedRequests,
      blockedRequests,
      categoryReady: { ...this.categoryReady },
      resourcesReady: this.resourcesReady,
      cacheMode: this.cacheMode,
      cacheEntries: this.cacheEntries,
      refreshingInBackground: this.refreshingInBackground,
      activeCategories: { ...this.options },
      dnsAi: this.getDnsAiStatus()
    };
  }

  async initialize({ refresh = false, options = this.options } = {}) {
    this.options = normalizeOptions(options);
    const native = this.bridge();
    if (native && typeof native.setProtectionOptions === "function") {
      native.setProtectionOptions(this.options.ads, this.options.trackers);
    }
    if (this.ready && !refresh) return this.getStatus();
    if (this.loading) {
      await this.loading;
      this.options = normalizeOptions(options);
      const readyNative = this.bridge();
      if (readyNative && typeof readyNative.setProtectionOptions === "function") {
        readyNative.setProtectionOptions(this.options.ads, this.options.trackers);
      }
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
    this.failedListDetails = [];
    this.refreshFailedLists = [];
    const native = this.bridge();
    if (!native || typeof native.initialize !== "function") {
      throw new Error("Le pont JNI du moteur Brave est absent. Vérifiez que l'APK contient les bibliothèques natives.");
    }

    const cached = await readCachedLists();
    const now = Date.now();
    const definitions = [...BRAVE_FILTER_LISTS, {
      name: "Brave resources",
      url: BRAVE_RESOURCES_URL,
      categories: [],
      resources: true
    }];
    const pending = definitions.filter(definition => {
      const entry = cached.get(definition.url);
      const stale = !entry || !Number.isFinite(entry.updatedAt) || now - entry.updatedAt > MAX_CACHE_AGE_MS;
      return refresh || stale;
    });

    const canStartFromCache = Object.values(REQUIRED_BY_CATEGORY).every(urls =>
      urls.some(url => {
        const entry = cached.get(url);
        return isUsableFilterListText(entry?.text);
      })
    );
    // Sur les TV peu puissantes, on démarre immédiatement avec les listes
    // locales déjà présentes, même périmées. Leur actualisation réseau se fait
    // après l'initialisation native, sans bloquer l'ouverture du navigateur.
    const deferStaleRefresh = typeof this.deferStaleRefresh === "function"
      ? Boolean(this.deferStaleRefresh())
      : Boolean(this.deferStaleRefresh);
    const useStaleCache = deferStaleRefresh && !refresh && canStartFromCache && pending.length > 0;
    const backgroundPending = useStaleCache ? pending : [];
    const downloadPending = useStaleCache ? [] : pending;

    const failedFetches = [];
    let pendingIndex = 0;
    const configuredConcurrency = typeof this.fetchConcurrency === "function"
      ? this.fetchConcurrency()
      : this.fetchConcurrency;
    const concurrency = Number.isFinite(Number(configuredConcurrency))
      ? Math.max(1, Math.min(12, Math.floor(Number(configuredConcurrency))))
      : FETCH_CONCURRENCY;
    const workers = Array.from(
      { length: Math.min(concurrency, downloadPending.length) },
      async () => {
        while (pendingIndex < downloadPending.length) {
          const definition = downloadPending[pendingIndex];
          pendingIndex += 1;
          try {
            const downloaded = await fetchDefinitionWithFallback(definition);
            const entry = { url: definition.url, name: definition.name, ...downloaded };
            if (definition.resources) {
              const parsed = JSON.parse(entry.text);
              if (!Array.isArray(parsed)) throw new Error("Le catalogue de ressources Brave doit être un tableau JSON.");
            }
            cached.set(definition.url, entry);
            await writeCachedList(entry);
          } catch (error) {
            failedFetches.push({
              name: definition.name,
              url: definition.url,
              resources: Boolean(definition.resources),
              message: error?.message || String(error)
            });
            console.warn("[WariSat] Ressource Brave indisponible après relances :", definition.name, error?.message || error);
          }
        }
      }
    );
    await Promise.all(workers);

    this.cachedLists = cached;
    this.cacheEntries = [...cached.values()].filter(entry => typeof entry?.text === "string").length;
    this.cacheMode = this.cacheEntries === 0 ? "empty" : (useStaleCache ? "stale-local" : (pending.length === 0 ? "fresh-local" : "updated"));
    const available = BRAVE_FILTER_LISTS
      .map(definition => cached.get(definition.url))
      .filter(entry => isUsableFilterListText(entry?.text));
    this.missingLists = BRAVE_FILTER_LISTS
      .filter(definition => !isUsableFilterListText(cached.get(definition.url)?.text))
      .map(definition => definition.name);
    this.failedLists = this.missingLists.length;
    this.failedListDetails = failedFetches.map(failure => ({
      name: failure.name, url: failure.url, message: failure.message
    }));
    this.refreshFailedLists = failedFetches
      .filter(failure => !failure.resources && !this.missingLists.includes(failure.name))
      .map(failure => failure.name);
    const resourcesFailure = failedFetches.find(failure => failure.resources);
    this.resourcesError = resourcesFailure?.message || null;
    const resourcesEntry = cached.get(BRAVE_RESOURCES_URL);
    const resourcesJson = resourcesEntry?.text || "[]";

    const filterText = {};
    for (const category of PROTECTION_CATEGORIES) {
      filterText[category] = BRAVE_FILTER_LISTS
        .filter(definition => definition.categories.includes(category))
        .map(definition => cached.get(definition.url)?.text)
        .filter(text => isUsableFilterListText(text))
    }

    for (const category of PROTECTION_CATEGORIES) {
      const hasRequired = REQUIRED_BY_CATEGORY[category].some(url => {
        const text = cached.get(url)?.text;
        return typeof text === "string" && text.trim().length > 5;
      });
      if (!hasRequired) filterText[category] = [];
    }

    const nativeStatus = parseBridgeResult(
      native.initialize(JSON.stringify(filterText.ads), JSON.stringify(filterText.trackers), resourcesJson),
      null
    );
    if (!nativeStatus?.ready) {
      throw new Error(nativeStatus?.error || "Le moteur Brave natif n'a pas pu être initialisé.");
    }

    this.categoryReady = {
      ads: Boolean(nativeStatus.categoryReady?.ads),
      trackers: Boolean(nativeStatus.categoryReady?.trackers)
    };
    if (typeof native.setProtectionOptions === "function") {
      native.setProtectionOptions(this.options.ads, this.options.trackers);
    }
    this.ready = this.categoryReady.ads || this.categoryReady.trackers;
    if (!this.ready) throw new Error("Aucune catégorie du moteur Brave natif n'est prête.");
    this.loadedLists = available.length;
    this.loadedListSources = BRAVE_FILTER_LISTS
      .map(definition => {
        const entry = cached.get(definition.url);
        return entry && typeof entry.text === "string" && entry.text.trim().length > 5
          ? { name: definition.name, sourceUrl: entry.sourceUrl || definition.url }
          : null;
      })
      .filter(Boolean);
    this.resourcesReady = Boolean(resourcesEntry);
    const timestamps = [...available, ...(resourcesEntry ? [resourcesEntry] : [])]
      .map(entry => Number(entry.updatedAt) || 0);
    this.updatedAt = timestamps.length
      ? new Date(Math.max(...timestamps)).toISOString()
      : null;
    this.error = null;
    if (backgroundPending.length) {
      void this.refreshStaleCacheInBackground(backgroundPending, concurrency);
    }
    return this.getStatus();
  }

  async refreshStaleCacheInBackground(definitions, concurrency) {
    if (this.refreshingInBackground || !Array.isArray(definitions) || !definitions.length) return;
    this.refreshingInBackground = true;
    this.onStatusChange(this.getStatus());
    let index = 0;
    const workers = Array.from({ length: Math.min(concurrency, definitions.length) }, async () => {
      while (index < definitions.length) {
        const definition = definitions[index++];
        try {
          const downloaded = await fetchDefinitionWithFallback(definition);
          const entry = { url: definition.url, name: definition.name, ...downloaded };
          if (definition.resources) {
            const parsed = JSON.parse(entry.text);
            if (!Array.isArray(parsed)) throw new Error("Le catalogue de ressources Brave doit être un tableau JSON.");
          }
          await writeCachedList(entry);
          this.cachedLists.set(definition.url, entry);
        } catch (error) {
          this.refreshFailedLists = [...new Set([...this.refreshFailedLists, definition.name])];
          this.failedListDetails = [...this.failedListDetails, {
            name: definition.name, url: definition.url, message: error?.message || String(error)
          }];
          console.warn("[WariSat] Actualisation différée d'une liste Brave impossible :", definition.name, error?.message || error);
        }
      }
    });
    await Promise.all(workers);
    this.cacheEntries = this.cachedLists.size;
    this.refreshingInBackground = false;
    this.cacheMode = this.refreshFailedLists.length ? "stale-local" : "fresh-local";
    const timestamps = [...this.cachedLists.values()].map(entry => Number(entry.updatedAt) || 0);
    if (timestamps.length) this.updatedAt = new Date(Math.max(...timestamps)).toISOString();
    this.onStatusChange(this.getStatus());
  }

  async release() {
    if (this.loading) {
      try { await this.loading; } catch (_) {}
    }
    const native = this.bridge();
    try {
      if (native && typeof native.setProtectionOptions === "function") native.setProtectionOptions(false, false);
      // Release the JNI engines without detaching the static request-interceptor
      // instance used by the host WebView for all servers.
      if (native && typeof native.release === "function") native.release();
      else if (native && typeof native.close === "function") native.close();
    } catch (error) {
      console.warn("[WariSat] Libération du moteur Brave impossible :", error);
    }
    this.ready = false;
    this.error = null;
    this.loadedLists = 0;
    this.loadedListSources = [];
    this.failedLists = 0;
    this.failedListDetails = [];
    this.missingLists = [];
    this.refreshFailedLists = [];
    this.resourcesError = null;
    this.blockedRequests = 0;
    this.categoryReady = { ads: false, trackers: false };
    this.resourcesReady = false;
    this.cachedLists.clear();
    this.cacheMode = "inactive";
    this.refreshingInBackground = false;
    this.onStatusChange(this.getStatus());
    return this.getStatus();
  }

  setOptions(options = {}) {
    this.options = normalizeOptions({ ...this.options, ...options });
    const native = this.bridge();
    if (native && typeof native.setProtectionOptions === "function") {
      native.setProtectionOptions(this.options.ads, this.options.trackers);
    }
    this.onStatusChange(this.getStatus());
    return this.getStatus();
  }

  check(url, sourceUrl, requestType, method, options = this.options) {
    if (!this.ready) return null;
    const active = normalizeOptions(options);
    const native = this.bridge();
    let rewrittenUrl = null;
    for (const category of PROTECTION_CATEGORIES) {
      if (!active[category] || !this.categoryReady[category]) continue;
      try {
        const result = parseBridgeResult(
          native.check(category, url, sourceUrl || "", requestType || "other", method || "GET"),
          null
        );
        if (!result || result.error) continue;
        if (result.shouldBlock) return result;
        if (result.rewrittenUrl) rewrittenUrl = result.rewrittenUrl;
      } catch (error) {
        console.warn("[WariSat] Vérification native Brave impossible (" + category + ") :", error);
      }
    }
    return { shouldBlock: false, rewrittenUrl, error: null };
  }

  cosmeticResources(url, options = this.options) {
    if (!this.ready || !url) return null;
    const active = normalizeOptions(options);
    const native = this.bridge();
    const combined = {
      hideSelectors: [],
      proceduralActions: [],
      exceptions: [],
      injectedScript: "",
      generichide: false
    };
    for (const category of PROTECTION_CATEGORIES) {
      if (!active[category] || !this.categoryReady[category]) continue;
      try {
        const resources = parseBridgeResult(native.cosmeticResources(category, url), null);
        if (!resources) continue;
        mergeUnique(combined.hideSelectors, resources.hideSelectors);
        mergeUnique(combined.proceduralActions, resources.proceduralActions);
        mergeUnique(combined.exceptions, resources.exceptions);
        if (resources.injectedScript) combined.injectedScript += resources.injectedScript + "\n";
        combined.generichide = combined.generichide || Boolean(resources.generichide);
      } catch (error) {
        console.warn("[WariSat] Ressources cosmétiques natives indisponibles (" + category + ") :", error);
      }
    }
    return combined;
  }

  hiddenClassIdSelectors(classes, ids, exceptions, options = this.options) {
    if (!this.ready) return [];
    const active = normalizeOptions(options);
    const native = this.bridge();
    const result = [];
    for (const category of PROTECTION_CATEGORIES) {
      if (!active[category] || !this.categoryReady[category]) continue;
      try {
        const selectors = parseBridgeResult(
          native.hiddenClassIdSelectors(
            category,
            JSON.stringify((classes || []).slice(0, 5000)),
            JSON.stringify((ids || []).slice(0, 5000)),
            JSON.stringify((exceptions || []).slice(0, 5000))
          ),
          []
        );
        mergeUnique(result, selectors);
      } catch (error) {
        console.warn("[WariSat] Sélecteurs génériques Brave indisponibles (" + category + ") :", error);
      }
    }
    return result.slice(0, 3000);
  }

  recordBlockedRequest() {
    this.blockedRequests += 1;
  }
}
