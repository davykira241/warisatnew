package ee.forgr.capacitor_inappbrowser;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Base64;

import java.net.IDN;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Local, deterministic TV Smart AI policy.
 * It converts repeated Brave advertising matches into reversible exact-host bans.
 * No page content, URLs, or browsing history are uploaded to a remote service.
 */
public final class WarisatDnsAiPolicy {
    private static final String PREFS = "warisat_tv_dns_ai";
    private static final String STATE_KEY = "state_v1";
    private static final int MAX_DOMAINS = 180;
    private static final int MAX_ACTIONS = 40;
    private static final int MIN_SIGNALS = 4;
    private static final int MIN_DISTINCT_SITES = 2;
    private static final long MIN_SIGNAL_INTERVAL_MS = 4000L;
    private static final long MIN_EVIDENCE_AGE_MS = 10000L;

    private static Context appContext;
    private static SharedPreferences preferences;
    private static boolean loaded;
    private static volatile boolean enabled;
    private static final LinkedHashMap<String, JSONObject> candidates = new LinkedHashMap<>();
    private static final LinkedHashMap<String, JSONObject> blocked = new LinkedHashMap<>();
    private static final LinkedHashSet<String> mediaHosts = new LinkedHashSet<>();
    private static final LinkedHashSet<String> allowedHosts = new LinkedHashSet<>();
    private static final JSONArray actions = new JSONArray();

    private WarisatDnsAiPolicy() {}

    public static synchronized void attachContext(Context context) {
        if (context == null) return;
        appContext = context.getApplicationContext();
        preferences = appContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!loaded) loadState();
    }

    public static synchronized void setEnabled(Context context, boolean value) {
        attachContext(context);
        enabled = value;
        addAction(value ? "agent-enabled" : "agent-disabled", "", value
            ? "Protection DNS adaptative activée pour le serveur Films."
            : "Protection DNS adaptative mise en pause.");
        persist();
    }

    public static boolean isEnabled() {
        return enabled;
    }

    public static synchronized boolean isBlocked(String rawHost) {
        if (!enabled) return false;
        String host = normalizeHost(rawHost);
        if (host.isEmpty() || allowedHosts.contains(host) || mediaHosts.contains(host)) return false;
        return blocked.containsKey(host);
    }

    public static synchronized boolean isMediaHost(String rawHost) {
        String host = normalizeHost(rawHost);
        return !host.isEmpty() && mediaHosts.contains(host);
    }

    public static synchronized boolean isAllowedDomain(String rawHost) {
        String host = normalizeHost(rawHost);
        return !host.isEmpty() && allowedHosts.contains(host);
    }

    public static synchronized void recordKnownAdDomain(Context context, String rawHost) {
        attachContext(context);
        String host = normalizeHost(rawHost);
        if (host.isEmpty() || mediaHosts.contains(host) || allowedHosts.contains(host) || blocked.containsKey(host)) return;
        JSONObject record = new JSONObject();
        put(record, "domain", host);
        put(record, "status", "blocked");
        put(record, "reason", "Moteur WariSat : domaine publicitaire connu.");
        put(record, "source", "known-ad");
        put(record, "signals", 1);
        put(record, "sites", new JSONArray());
        put(record, "createdAt", System.currentTimeMillis());
        blocked.put(host, record);
        candidates.remove(host);
        trimMap(blocked);
        addAction("known-ad-block", host, "Domaine reconnu par la protection publicitaire locale.");
        persist();
    }

    /** Called only when the Brave advertising category blocks a third-party request. */
    public static synchronized void recordAdSignal(Context context, String rawHost,
        String pageUrl, String requestType) {
        if (!enabled) return;
        attachContext(context);
        String host = normalizeHost(rawHost);
        String site = normalizeHost(Uri.parse(pageUrl == null ? "" : pageUrl).getHost());
        if (host.isEmpty() || site.isEmpty() || !isEligibleRequestType(requestType)) return;
        if (host.equals(site) || host.endsWith("." + site) || site.endsWith("." + host)) return;
        if (mediaHosts.contains(host) || allowedHosts.contains(host) || blocked.containsKey(host)) return;

        long now = System.currentTimeMillis();
        boolean changed = false;
        JSONObject record = candidates.get(host);
        if (record == null) {
            record = new JSONObject();
            put(record, "domain", host);
            put(record, "firstSeenAt", now);
            put(record, "lastSignalAt", 0L);
            put(record, "signals", 0);
            put(record, "sites", new JSONArray());
            put(record, "status", "candidate");
            put(record, "reason", "En attente de confirmations croisées.");
            candidates.put(host, record);
            changed = true;
        }

        long last = record.optLong("lastSignalAt", 0L);
        if (last == 0L || now - last >= MIN_SIGNAL_INTERVAL_MS) {
            put(record, "lastSignalAt", now);
            put(record, "signals", record.optInt("signals", 0) + 1);
            changed = true;
        }
        JSONArray sites = record.optJSONArray("sites");
        if (sites == null) sites = new JSONArray();
        if (!contains(sites, site)) { sites.put(site); changed = true; }
        put(record, "sites", sites);
        if (changed) put(record, "updatedAt", now);

        int signals = record.optInt("signals", 0);
        long age = now - record.optLong("firstSeenAt", now);
        if (signals >= MIN_SIGNALS && sites.length() >= MIN_DISTINCT_SITES && age >= MIN_EVIDENCE_AGE_MS) {
            JSONObject ban = new JSONObject();
            put(ban, "domain", host);
            put(ban, "status", "blocked");
            put(ban, "reason", "Correspondances Brave répétées sur plusieurs sites.");
            put(ban, "source", "local-ai");
            put(ban, "signals", signals);
            put(ban, "sites", sites);
            put(ban, "createdAt", now);
            blocked.put(host, ban);
            candidates.remove(host);
            trimMap(blocked);
            addAction("auto-ban", host, "Banni après " + signals + " signaux sur " + sites.length() + " sites distincts.");
        }
        if (changed) {
            trimMap(candidates);
            persist();
        }
    }

    /** Media evidence has priority over an inferred advertising classification. */
    public static synchronized void recordMediaDomain(Context context, String rawHost) {
        attachContext(context);
        String host = normalizeHost(rawHost);
        if (host.isEmpty()) return;
        boolean wasBlocked = blocked.remove(host) != null;
        candidates.remove(host);
        if (mediaHosts.add(host)) {
            trimSet(mediaHosts);
            addAction(wasBlocked ? "auto-unban-media" : "media-protected", host,
                "Domaine confirmé comme hôte de flux ; exclusion du bannissement automatique.");
            persist();
        } else if (wasBlocked) {
            addAction("auto-unban-media", host, "Bannissement automatique retiré après détection média.");
            persist();
        }
    }

    public static synchronized void recordDnsGuardBlock(Context context, String rawHost, int rcode) {
        attachContext(context);
        String host = normalizeHost(rawHost);
        if (host.isEmpty()) return;
        addAction("dnsguard-block", host, "DNSGuard a refusé la résolution (RCODE " + rcode + ").");
        persist();
    }

    public static synchronized boolean allowDomain(Context context, String rawHost) {
        attachContext(context);
        String host = normalizeHost(rawHost);
        if (host.isEmpty()) return false;
        blocked.remove(host);
        candidates.remove(host);
        allowedHosts.add(host);
        trimSet(allowedHosts);
        addAction("manual-allow", host, "Domaine retiré de la liste de blocage automatique.");
        persist();
        return true;
    }

    public static synchronized String getStatus() {
        JSONObject result = new JSONObject();
        try {
            result.put("enabled", enabled);
            result.put("engine", "WariSat TV Smart AI · local rules");
            result.put("automaticBans", blocked.size());
            result.put("candidates", candidates.size());
            result.put("protectedMediaDomains", mediaHosts.size());
            result.put("allowedDomains", allowedHosts.size());
            result.put("threshold", new JSONObject()
                .put("signals", MIN_SIGNALS)
                .put("distinctSites", MIN_DISTINCT_SITES)
                .put("minimumEvidenceAgeMs", MIN_EVIDENCE_AGE_MS));
            JSONArray domains = new JSONArray();
            for (JSONObject item : blocked.values()) domains.put(new JSONObject(item.toString()));
            for (JSONObject item : candidates.values()) domains.put(new JSONObject(item.toString()));
            result.put("domains", domains);
            result.put("actions", new JSONArray(actions.toString()));
            result.put("mediaDomains", new JSONArray(new ArrayList<>(mediaHosts)));
            result.put("allowed", new JSONArray(new ArrayList<>(allowedHosts)));
        } catch (Exception ignored) {}
        return result.toString();
    }

    static synchronized boolean isEligibleRequestType(String requestType) {
        if (requestType == null) return false;
        String type = requestType.toLowerCase(Locale.ROOT);
        return "script".equals(type) || "image".equals(type)
            || "stylesheet".equals(type) || "xmlhttprequest".equals(type);
    }

    static synchronized boolean isValidDomainForTesting(String value) {
        return !normalizeHost(value).isEmpty();
    }

    private static String normalizeHost(String rawHost) {
        if (rawHost == null) return "";
        String input = rawHost.trim().toLowerCase(Locale.ROOT);
        while (input.endsWith(".")) input = input.substring(0, input.length() - 1);
        if (input.isEmpty() || input.length() > 253 || input.indexOf('/') >= 0
            || input.indexOf('@') >= 0 || input.indexOf(':') >= 0 || input.indexOf(' ') >= 0) return "";
        if (input.matches("[0-9.]+") || "localhost".equals(input)) return "";
        try {
            String ascii = IDN.toASCII(input, IDN.USE_STD3_ASCII_RULES).toLowerCase(Locale.ROOT);
            if (ascii.indexOf('.') < 1 || ascii.startsWith(".") || ascii.endsWith(".")) return "";
            for (String label : ascii.split("\\.")) {
                if (label.isEmpty() || label.length() > 63) return "";
            }
            return ascii;
        } catch (IllegalArgumentException error) {
            return "";
        }
    }

    private static boolean contains(JSONArray values, String value) {
        for (int i = 0; i < values.length(); i++) {
            if (value.equals(values.optString(i))) return true;
        }
        return false;
    }

    private static void addAction(String type, String domain, String reason) {
        try {
            JSONObject item = new JSONObject();
            item.put("type", type);
            item.put("domain", domain);
            item.put("reason", reason);
            item.put("at", System.currentTimeMillis());
            actions.put(item);
            while (actions.length() > MAX_ACTIONS) {
                JSONArray replacement = new JSONArray();
                for (int i = 1; i < actions.length(); i++) replacement.put(actions.get(i));
                while (actions.length() > 0) actions.remove(actions.length() - 1);
                for (int i = 0; i < replacement.length(); i++) actions.put(replacement.get(i));
            }
        } catch (Exception ignored) {}
    }

    private static void trimMap(LinkedHashMap<String, JSONObject> map) {
        while (map.size() > MAX_DOMAINS) {
            Iterator<String> iterator = map.keySet().iterator();
            if (!iterator.hasNext()) return;
            iterator.next();
            iterator.remove();
        }
    }

    private static void trimSet(LinkedHashSet<String> values) {
        while (values.size() > MAX_DOMAINS) {
            Iterator<String> iterator = values.iterator();
            if (!iterator.hasNext()) return;
            iterator.next();
            iterator.remove();
        }
    }

    private static void loadState() {
        loaded = true;
        if (preferences == null) return;
        try {
            JSONObject state = new JSONObject(preferences.getString(STATE_KEY, "{}"));
            loadMap(state.optJSONArray("candidates"), candidates);
            loadMap(state.optJSONArray("blocked"), blocked);
            loadSet(state.optJSONArray("media"), mediaHosts);
            loadSet(state.optJSONArray("allowed"), allowedHosts);
            JSONArray savedActions = state.optJSONArray("actions");
            if (savedActions != null) {
                int start = Math.max(0, savedActions.length() - MAX_ACTIONS);
                for (int i = start; i < savedActions.length(); i++) actions.put(savedActions.get(i));
            }
        } catch (Exception ignored) {
            candidates.clear();
            blocked.clear();
            mediaHosts.clear();
            allowedHosts.clear();
        }
    }

    private static void loadMap(JSONArray source, LinkedHashMap<String, JSONObject> destination) {
        if (source == null) return;
        for (int i = 0; i < source.length(); i++) {
            JSONObject item = source.optJSONObject(i);
            if (item == null) continue;
            String host = normalizeHost(item.optString("domain", ""));
            if (!host.isEmpty()) destination.put(host, item);
        }
        trimMap(destination);
    }

    private static void loadSet(JSONArray source, LinkedHashSet<String> destination) {
        if (source == null) return;
        for (int i = 0; i < source.length(); i++) {
            String host = normalizeHost(source.optString(i, ""));
            if (!host.isEmpty()) destination.add(host);
        }
        trimSet(destination);
    }

    private static void persist() {
        if (preferences == null) return;
        try {
            JSONObject state = new JSONObject();
            state.put("candidates", mapToArray(candidates));
            state.put("blocked", mapToArray(blocked));
            state.put("media", new JSONArray(new ArrayList<>(mediaHosts)));
            state.put("allowed", new JSONArray(new ArrayList<>(allowedHosts)));
            state.put("actions", new JSONArray(actions.toString()));
            preferences.edit().putString(STATE_KEY, state.toString()).apply();
        } catch (Exception ignored) {}
    }

    private static JSONArray mapToArray(LinkedHashMap<String, JSONObject> source) {
        JSONArray array = new JSONArray();
        for (JSONObject item : source.values()) array.put(item);
        return array;
    }

    private static void put(JSONObject object, String key, Object value) {
        try { object.put(key, value); } catch (Exception ignored) {}
    }
}