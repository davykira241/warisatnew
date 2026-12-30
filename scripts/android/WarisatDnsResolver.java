package __PACKAGE_NAME__;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.IDN;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * WariSat-scoped DNS policy for the native streaming proxy.
 *
 * Order: Google Public DNS over HTTPS (8.8.8.8), Google UDP fallback, the
 * configured LAN DNS (192.168.1.254) only on a reachable Wi-Fi route,
 * Cloudflare DoH as an independent fallback, then Android's configured resolver.
 *
 * Every answer is checked before it can be used for an outbound connection.
 */
public final class WarisatDnsResolver implements Dns {
    private static final int DNS_PORT = 53;
    private static final int DNS_TIMEOUT_MS = 850;
    private static final int MAX_PACKET_SIZE = 4096;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final byte[] GOOGLE_DNS = new byte[] { 8, 8, 8, 8 };
    private static final byte[] LAN_DNS = new byte[] { (byte) 192, (byte) 168, 1, (byte) 254 };
    private static final long SYSTEM_DNS_SUCCESS_TTL_MS = 20000L;
    private static final long SYSTEM_DNS_FAILURE_TTL_MS = 4000L;
    // Short positive cache avoids repeating DNS work for page assets and stream segments.
    private static final long DNS_RESULT_CACHE_TTL_MS = 30000L;
    private static final long DNS_FAILURE_CACHE_TTL_MS = 2000L;

    // Fixed-IP bootstrap keeps DoH usable even when the mobile carrier DNS fails.
    private static final OkHttpClient GOOGLE_DOH_CLIENT = createDohClient(
        "dns.google",
        new byte[][] {
            new byte[] { 8, 8, 8, 8 },
            new byte[] { 8, 8, 4, 4 }
        }
    );
    private static final OkHttpClient CLOUDFLARE_DOH_CLIENT = createDohClient(
        "cloudflare-dns.com",
        new byte[][] {
            new byte[] { 1, 1, 1, 1 },
            new byte[] { 1, 0, 0, 1 }
        }
    );

    private static final OkHttpClient DNSGUARD_DOH_CLIENT = createDohClient(
        "dns.dnsguard.pub",
        new byte[][] {
            new byte[] { 62, (byte) 192, (byte) 153, (byte) 242 },
            new byte[] { 62, (byte) 192, (byte) 153, (byte) 243 }
        }, 1300, 1500, 1900
    );

    private static volatile int dnsGuardFailures = 0;
    private static volatile long dnsGuardCooldownUntil = 0L;
    private static volatile long dnsGuardLastLatencyMs = 0L;
    private static volatile String lastResolverName = "Android DNS";

    private final Context context;
    private final ConcurrentHashMap<String, SystemDnsProbe> systemDnsProbeCache =
        new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, DnsCacheEntry> dnsResultCache =
        new ConcurrentHashMap<>();

    public WarisatDnsResolver(Context context) {
        this.context = context == null ? null : context.getApplicationContext();
        WarisatDnsAiPolicy.attachContext(this.context);
    }

    private static OkHttpClient createDohClient(String resolverHost, byte[][] bootstrapAddresses) {
        return createDohClient(resolverHost, bootstrapAddresses, 2500, 2500, 4000);
    }

    private static OkHttpClient createDohClient(String resolverHost, byte[][] bootstrapAddresses,
        int connectTimeoutMs, int readTimeoutMs, int callTimeoutMs) {
        final List<InetAddress> bootstrap = new ArrayList<>();
        for (byte[] bytes : bootstrapAddresses) {
            try {
                bootstrap.add(InetAddress.getByAddress(bytes));
            } catch (UnknownHostException impossible) {
                throw new ExceptionInInitializerError(impossible);
            }
        }
        final List<InetAddress> fixedAddresses = java.util.Collections.unmodifiableList(bootstrap);
        return new OkHttpClient.Builder()
            .dns(host -> resolverHost.equalsIgnoreCase(host)
                ? fixedAddresses
                : Dns.SYSTEM.lookup(host))
            .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
            .callTimeout(callTimeoutMs, TimeUnit.MILLISECONDS)
            .retryOnConnectionFailure(false)
            .followRedirects(false)
            .build();
    }

    private List<InetAddress> queryDoh(String hostname, String resolverHost,
        String path, OkHttpClient client) {
        for (int recordType : new int[] { 1, 28 }) {
            try {
                HttpUrl url = new HttpUrl.Builder()
                    .scheme("https")
                    .host(resolverHost)
                    .addPathSegment(path)
                    .addQueryParameter("name", hostname)
                    .addQueryParameter("type", recordType == 1 ? "A" : "AAAA")
                    .build();
                Request request = new Request.Builder()
                    .url(url)
                    .header("Accept", "application/dns-json")
                    .build();

                try (Response response = client.newCall(request).execute()) {
                    if (!response.isSuccessful() || response.body() == null) continue;
                    JSONObject json = new JSONObject(response.body().string());
                    if (json.optInt("Status", 2) != 0) continue;
                    JSONArray answers = json.optJSONArray("Answer");
                    if (answers == null) continue;

                    List<InetAddress> addresses = new ArrayList<>();
                    for (int i = 0; i < answers.length(); i++) {
                        JSONObject answer = answers.optJSONObject(i);
                        if (answer == null || answer.optInt("type", -1) != recordType) continue;
                        String raw = answer.optString("data", "").trim();
                        if (raw.isEmpty()) continue;
                        try {
                            InetAddress address = recordType == 1
                                ? parseIpv4Literal(raw)
                                : (raw.indexOf(':') >= 0 ? InetAddress.getByName(raw) : null);
                            if (address != null) addresses.add(address);
                        } catch (Exception ignored) {
                            // Ignore malformed records and keep any valid answer.
                        }
                    }
                    if (!addresses.isEmpty()) return addresses;
                }
            } catch (Exception ignored) {
                // Try AAAA or the next secure resolver.
            }
        }
        return new ArrayList<>();
    }

    /** Checks Android's resolver with a short cache to avoid probing each WebView resource. */
    public boolean isSystemResolvable(String hostname) {
        if (hostname == null || hostname.trim().isEmpty()) return false;
        final String asciiHost;
        try {
            asciiHost = IDN.toASCII(hostname.trim(), IDN.USE_STD3_ASCII_RULES);
        } catch (IllegalArgumentException error) {
            return false;
        }

        String key = asciiHost.toLowerCase(java.util.Locale.ROOT);
        long now = System.currentTimeMillis();
        SystemDnsProbe cached = systemDnsProbeCache.get(key);
        if (cached != null && cached.expiresAt > now) return cached.resolved;

        boolean resolved;
        try {
            List<InetAddress> addresses = Dns.SYSTEM.lookup(asciiHost);
            resolved = addresses != null && !addresses.isEmpty();
        } catch (Exception error) {
            resolved = false;
        }
        long ttl = resolved ? SYSTEM_DNS_SUCCESS_TTL_MS : SYSTEM_DNS_FAILURE_TTL_MS;
        systemDnsProbeCache.put(key, new SystemDnsProbe(resolved, now + ttl));
        return resolved;
    }

    public static void setTvSmartAiEnabled(Context context, boolean enabled) {
        WarisatDnsAiPolicy.setEnabled(context, enabled);
        if (!enabled) {
            dnsGuardFailures = 0;
            dnsGuardCooldownUntil = 0L;
            lastResolverName = "Android DNS";
        }
    }

    public static String getTvSmartAiStatus() {
        try {
            JSONObject policy = new JSONObject(WarisatDnsAiPolicy.getStatus());
            boolean enabled = WarisatDnsAiPolicy.isEnabled();
            long now = System.currentTimeMillis();
            boolean coolingDown = dnsGuardCooldownUntil > now;
            boolean mediaBypass = lastResolverName != null && lastResolverName.startsWith("Hôte média protégé");
            boolean manualBypass = lastResolverName != null && lastResolverName.startsWith("Domaine autorisé");
            String priority = !enabled ? "inactive" : (coolingDown ? "fallback" :
                (mediaBypass ? "media-bypass" : (manualBypass ? "manual-allow" : "first")));
            String order = !enabled ? "Android → Google DoH → Google UDP → DNS Wi-Fi → Cloudflare DoH"
                : (coolingDown ? "Android → Google DoH → Cloudflare DoH → Google UDP → DNS Wi-Fi (DNSGuard en pause)"
                : ((mediaBypass || manualBypass)
                    ? "Android → Google DoH → Cloudflare DoH → Google UDP → DNS Wi-Fi (exception média/autorisation)"
                    : "DNSGuard → Android → Google DoH → Cloudflare DoH → Google UDP → DNS Wi-Fi"));
            policy.put("dnsGuard", new JSONObject()
                .put("provider", "DNSGuard")
                .put("endpoint", "https://dns.dnsguard.pub/dns-query")
                .put("priority", priority)
                .put("failures", dnsGuardFailures)
                .put("cooldownUntil", dnsGuardCooldownUntil)
                .put("lastLatencyMs", dnsGuardLastLatencyMs)
                .put("coolingDown", coolingDown));
            policy.put("activeResolver", lastResolverName);
            policy.put("trafficScope", "Proxy natif WariSat et secours DNS WebView ; pas le DNS système global.");
            policy.put("resolverPriority", order);
            return policy.toString();
        } catch (Exception error) {
            return WarisatDnsAiPolicy.getStatus();
        }
    }
    public void markMediaHost(String hostname) {
        WarisatDnsAiPolicy.recordMediaDomain(context, hostname);
    }

    private static final class DnsGuardResult {
        final boolean answered;
        final boolean blocked;
        final int rcode;
        final List<InetAddress> addresses;
        DnsGuardResult(boolean answered, boolean blocked, int rcode, List<InetAddress> addresses) {
            this.answered = answered;
            this.blocked = blocked;
            this.rcode = rcode;
            this.addresses = addresses;
        }
    }

    static boolean isTerminalDnsGuardRcodeForTesting(int rcode) {
        return rcode == 3 || rcode == 5; // NXDOMAIN or REFUSED must never be bypassed.
    }

    private DnsGuardResult queryDnsGuard(String hostname) {
        Set<InetAddress> collected = new LinkedHashSet<>();
        boolean answered = false;
        boolean unavailable = false;
        for (int recordType : new int[] { 1, 28 }) {
            try {
                byte[] query = buildQuery(hostname, recordType);
                String encoded = Base64.encodeToString(query,
                    Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
                HttpUrl url = new HttpUrl.Builder()
                    .scheme("https")
                    .host("dns.dnsguard.pub")
                    .addPathSegment("dns-query")
                    .addQueryParameter("dns", encoded)
                    .build();
                Request request = new Request.Builder()
                    .url(url)
                    .header("Accept", "application/dns-message")
                    .build();
                try (Response response = DNSGUARD_DOH_CLIENT.newCall(request).execute()) {
                    if (!response.isSuccessful() || response.body() == null) {
                        unavailable = true;
                        continue;
                    }
                    byte[] data = response.body().bytes();
                    if (data.length < 12 || readU16(data, 0) != readU16(query, 0)) {
                        unavailable = true;
                        continue;
                    }
                    int flags = readU16(data, 2);
                    if ((flags & 0x8000) == 0 || (flags & 0x0200) != 0) {
                        unavailable = true;
                        continue;
                    }
                    int rcode = flags & 0x000f;
                    if (isTerminalDnsGuardRcodeForTesting(rcode)) {
                        return new DnsGuardResult(true, true, rcode, new ArrayList<>());
                    }
                    if (rcode != 0) {
                        unavailable = true;
                        continue;
                    }
                    answered = true;
                    parseAnswers(data, data.length, readU16(query, 0), recordType, collected);
                    if (!collected.isEmpty()) break;
                }
            } catch (Exception ignored) {
                unavailable = true;
            }
        }
        return new DnsGuardResult(answered && !unavailable, false, 0, new ArrayList<>(collected));
    }
    private static synchronized void markDnsGuardHealthy(long latencyMs) {
        dnsGuardFailures = 0;
        dnsGuardCooldownUntil = 0L;
        dnsGuardLastLatencyMs = Math.max(0L, latencyMs);
        lastResolverName = "DNSGuard";
    }

    private static synchronized void markDnsGuardUnavailable(long latencyMs) {
        dnsGuardFailures++;
        dnsGuardLastLatencyMs = Math.max(0L, latencyMs);
        if (dnsGuardFailures >= 2) {
            dnsGuardCooldownUntil = System.currentTimeMillis() + 90000L;
        }
        lastResolverName = "Secours DNS (DNSGuard indisponible)";
    }

    @Override
    public List<InetAddress> lookup(String hostname) throws UnknownHostException {
        if (hostname == null || hostname.trim().isEmpty()) {
            throw new UnknownHostException("Nom d’hôte vide.");
        }

        String host = hostname.trim();
        if (host.indexOf(':') >= 0) {
            InetAddress literal = InetAddress.getByName(host);
            requirePublicAddress(literal, host);
            return java.util.Collections.singletonList(literal);
        }
        if (host.matches("[0-9.]+")) {
            InetAddress literal = parseIpv4Literal(host);
            requirePublicAddress(literal, host);
            return java.util.Collections.singletonList(literal);
        }

        final String asciiHost;
        try {
            asciiHost = IDN.toASCII(host, IDN.USE_STD3_ASCII_RULES);
        } catch (IllegalArgumentException error) {
            throw new UnknownHostException("Nom de domaine invalide : " + host);
        }
        String normalizedHost = asciiHost.toLowerCase(java.util.Locale.ROOT);

        // Auto-bans are checked before the positive DNS cache, so a previously
        // resolved advertising domain cannot bypass a newly added local action.
        if (WarisatDnsAiPolicy.isBlocked(normalizedHost)) {
            throw new UnknownHostException("Domaine bloqué par WariSat TV Smart AI : " + normalizedHost);
        }

        long now = System.currentTimeMillis();
        DnsCacheEntry cached = dnsResultCache.get(normalizedHost);
        if (cached != null && cached.expiresAt > now) {
            if (cached.addresses.isEmpty()) {
                throw new UnknownHostException("Résolution DNS temporairement indisponible pour " + host);
            }
            return new ArrayList<>(cached.addresses);
        }

        boolean tvAi = WarisatDnsAiPolicy.isEnabled();
        boolean mediaHost = tvAi && WarisatDnsAiPolicy.isMediaHost(normalizedHost);
        boolean manuallyAllowedHost = tvAi && WarisatDnsAiPolicy.isAllowedDomain(normalizedHost);
        if (tvAi && !mediaHost && !manuallyAllowedHost && dnsGuardCooldownUntil <= now) {
            long started = System.currentTimeMillis();
            DnsGuardResult guard = queryDnsGuard(normalizedHost);
            long latency = System.currentTimeMillis() - started;
            if (guard.blocked) {
                markDnsGuardHealthy(latency);
                WarisatDnsAiPolicy.recordDnsGuardBlock(context, normalizedHost, guard.rcode);
                throw new UnknownHostException("DNSGuard a bloqué le domaine " + normalizedHost
                    + " (RCODE " + guard.rcode + ").");
            }
            if (!guard.addresses.isEmpty()) {
                markDnsGuardHealthy(latency);
                return cacheAndReturn(normalizedHost, validateAnswers(guard.addresses, host));
            }
            if (guard.answered) {
                markDnsGuardHealthy(latency);
                throw new UnknownHostException("DNSGuard ne retourne aucune adresse pour " + normalizedHost
                    + " ; aucun résolveur non filtrant ne sera utilisé.");
            }
            markDnsGuardUnavailable(latency);
        } else if (tvAi && mediaHost) {
            lastResolverName = "Hôte média protégé · DNS système";
        } else if (tvAi && manuallyAllowedHost) {
            lastResolverName = "Domaine autorisé · DNS système";
        }

        // Android is the low-latency fallback. DNSGuard transport failures switch
        // here automatically; a DNSGuard REFUSED/NXDOMAIN result never reaches this path.
        try {
            List<InetAddress> system = Dns.SYSTEM.lookup(asciiHost);
            if (system != null && !system.isEmpty()) {
                lastResolverName = "Android DNS";
                return cacheAndReturn(normalizedHost, validateAnswers(system, host));
            }
        } catch (UnknownHostException ignored) {
            // Continue with an independent encrypted resolver.
        }

        List<InetAddress> googleDoh = queryDoh(asciiHost, "dns.google", "resolve", GOOGLE_DOH_CLIENT);
        if (!googleDoh.isEmpty()) {
            lastResolverName = "Google DoH";
            return cacheAndReturn(normalizedHost, validateAnswers(googleDoh, host));
        }

        if (tvAi) {
            List<InetAddress> cloudflareDoh = queryDoh(
                asciiHost, "cloudflare-dns.com", "dns-query", CLOUDFLARE_DOH_CLIENT
            );
            if (!cloudflareDoh.isEmpty()) {
                lastResolverName = "Cloudflare DoH";
                return cacheAndReturn(normalizedHost, validateAnswers(cloudflareDoh, host));
            }
        }

        // Clear-text resolvers are last resort, after encrypted providers.
        List<InetAddress> google = queryServer(inetAddress(GOOGLE_DNS), asciiHost);
        if (!google.isEmpty()) {
            lastResolverName = "Google UDP";
            return cacheAndReturn(normalizedHost, validateAnswers(google, host));
        }

        if (isLanDnsReachable()) {
            List<InetAddress> lan = queryServer(inetAddress(LAN_DNS), asciiHost);
            if (!lan.isEmpty()) {
                lastResolverName = "DNS local Wi-Fi";
                return cacheAndReturn(normalizedHost, validateAnswers(lan, host));
            }
        }

        if (!tvAi) {
            List<InetAddress> cloudflareDoh = queryDoh(
                asciiHost, "cloudflare-dns.com", "dns-query", CLOUDFLARE_DOH_CLIENT
            );
            if (!cloudflareDoh.isEmpty()) {
                lastResolverName = "Cloudflare DoH";
                return cacheAndReturn(normalizedHost, validateAnswers(cloudflareDoh, host));
            }
        }

        throw new UnknownHostException("Résolution DNS impossible pour " + host
            + " (DNSGuard/Android/Google DoH/Cloudflare DoH/Google UDP/DNS Wi-Fi).");
    }

    private List<InetAddress> cacheAndReturn(String hostname, List<InetAddress> addresses) {
        String key = hostname.toLowerCase(java.util.Locale.ROOT);
        List<InetAddress> safeCopy = java.util.Collections.unmodifiableList(new ArrayList<>(addresses));
        dnsResultCache.put(key, new DnsCacheEntry(safeCopy,
            System.currentTimeMillis() + DNS_RESULT_CACHE_TTL_MS));
        return new ArrayList<>(safeCopy);
    }

    private static final class DnsCacheEntry {
        final List<InetAddress> addresses;
        final long expiresAt;
        DnsCacheEntry(List<InetAddress> addresses, long expiresAt) {
            this.addresses = addresses;
            this.expiresAt = expiresAt;
        }
    }

    private static final class SystemDnsProbe {
        final boolean resolved;
        final long expiresAt;
        SystemDnsProbe(boolean resolved, long expiresAt) {
            this.resolved = resolved;
            this.expiresAt = expiresAt;
        }
    }

    private List<InetAddress> queryServer(InetAddress server, String hostname) {
        Set<InetAddress> addresses = new LinkedHashSet<>();
        queryRecord(server, hostname, 1, addresses);
        queryRecord(server, hostname, 28, addresses);
        return new ArrayList<>(addresses);
    }

    private void queryRecord(InetAddress server, String hostname, int recordType, Set<InetAddress> output) {
        final byte[] query;
        try {
            query = buildQuery(hostname, recordType);
        } catch (IOException error) {
            return;
        }

        try (DatagramSocket socket = new DatagramSocket()) {
            socket.connect(new InetSocketAddress(server, DNS_PORT));
            socket.setSoTimeout(DNS_TIMEOUT_MS);
            socket.send(new DatagramPacket(query, query.length));

            byte[] buffer = new byte[MAX_PACKET_SIZE];
            DatagramPacket response = new DatagramPacket(buffer, buffer.length);
            socket.receive(response);
            parseAnswers(buffer, response.getLength(), readU16(query, 0), recordType, output);
        } catch (IOException ignored) {
            // Continue with the next record type or resolver.
        }
    }

    private boolean isLanDnsReachable() {
        if (context == null) return false;
        try {
            ConnectivityManager manager =
                (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (manager == null) return false;

            Network network = manager.getActiveNetwork();
            if (network == null) return false;

            NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
            if (capabilities == null || !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                return false;
            }

            LinkProperties properties = manager.getLinkProperties(network);
            if (properties == null) return false;

            InetAddress router = inetAddress(LAN_DNS);
            for (RouteInfo route : properties.getRoutes()) {
                if (route == null) continue;
                if (!route.isDefaultRoute() && route.matches(router)) return true;
                if (route.isDefaultRoute() && router.equals(route.getGateway())) return true;
            }
        } catch (Exception ignored) {
            // Never try a private LAN resolver when reachability is uncertain.
        }
        return false;
    }

    private static InetAddress parseIpv4Literal(String value) throws UnknownHostException {
        String[] parts = value.split("\\.", -1);
        if (parts.length != 4) throw new UnknownHostException("Adresse IPv4 invalide : " + value);
        byte[] bytes = new byte[4];
        for (int i = 0; i < 4; i++) {
            if (parts[i].isEmpty() || parts[i].length() > 3) {
                throw new UnknownHostException("Adresse IPv4 invalide : " + value);
            }
            try {
                int octet = Integer.parseInt(parts[i]);
                if (octet < 0 || octet > 255) throw new NumberFormatException();
                bytes[i] = (byte) octet;
            } catch (NumberFormatException error) {
                throw new UnknownHostException("Adresse IPv4 invalide : " + value);
            }
        }
        return InetAddress.getByAddress(bytes);
    }

    private static List<InetAddress> validateAnswers(List<InetAddress> answers, String hostname)
        throws UnknownHostException {
        if (answers == null || answers.isEmpty()) throw new UnknownHostException(hostname);
        LinkedHashSet<InetAddress> safe = new LinkedHashSet<>();
        for (InetAddress address : answers) {
            if (!isPublicAddress(address)) {
                throw new UnknownHostException("Destination privée ou réservée refusée pour " + hostname
                    + " : " + (address == null ? "adresse inconnue" : address.getHostAddress()));
            }
            safe.add(address);
        }
        if (safe.isEmpty()) throw new UnknownHostException(hostname);
        return new ArrayList<>(safe);
    }

    public static boolean isPublicAddress(InetAddress address) {
        if (address == null || address.isAnyLocalAddress() || address.isLoopbackAddress()
            || address.isLinkLocalAddress() || address.isSiteLocalAddress()
            || address.isMulticastAddress()) {
            return false;
        }

        byte[] bytes = address.getAddress();
        if (address instanceof Inet4Address) {
            int a = bytes[0] & 0xff;
            int b = bytes[1] & 0xff;
            int c = bytes[2] & 0xff;
            if (a == 0 || a == 10 || a == 127 || a >= 224) return false;
            if (a == 100 && b >= 64 && b <= 127) return false;       // RFC 6598
            if (a == 169 && b == 254) return false;                  // link-local
            if (a == 172 && b >= 16 && b <= 31) return false;
            if (a == 192 && (b == 168 || b == 0 && c == 0 || b == 0 && c == 2)) return false;
            if (a == 198 && (b == 18 || b == 19 || b == 51 && c == 100)) return false;
            if (a == 203 && b == 0 && c == 113) return false;
            if (a == 192 && b == 88 && c == 99) return false;
            if (a == 255) return false;
            return true;
        }

        if (address instanceof Inet6Address) {
            // Reject IPv4-mapped IPv6 unless it maps to a publicly routable IPv4.
            if (bytes.length == 16) {
                boolean mapped = true;
                for (int i = 0; i < 10; i++) mapped &= bytes[i] == 0;
                mapped &= (bytes[10] & 0xff) == 0xff && (bytes[11] & 0xff) == 0xff;
                if (mapped) {
                    try {
                        return isPublicAddress(InetAddress.getByAddress(Arrays.copyOfRange(bytes, 12, 16)));
                    } catch (UnknownHostException ignored) {
                        return false;
                    }
                }
            }
            int first = bytes[0] & 0xff;
            // Only global unicast 2000::/3 is accepted. This excludes ULA,
            // link-local, multicast, unspecified, NAT64 and other special-use ranges.
            if (first < 0x20 || first > 0x3f) return false;
            if ((bytes[0] & 0xff) == 0x20 && (bytes[1] & 0xff) == 0x01
                && (bytes[2] & 0xff) == 0x0d && (bytes[3] & 0xff) == 0xb8) return false; // documentation
            if ((bytes[0] & 0xff) == 0x20 && (bytes[1] & 0xff) == 0x01
                && (bytes[2] & 0xff) == 0x00
                && (((bytes[3] & 0xf0) == 0x10) || ((bytes[3] & 0xf0) == 0x20))) return false; // ORCHID
            int secondHextet = ((bytes[2] & 0xff) << 8) | (bytes[3] & 0xff);
            if ((bytes[0] & 0xff) == 0x20 && (bytes[1] & 0xff) == 0x01
                && secondHextet <= 0x01ff) return false; // special-use 2001::/23
            if ((bytes[0] & 0xff) == 0x20 && (bytes[1] & 0xff) == 0x02) return false; // 6to4
            if ((bytes[0] & 0xff) == 0x3f && (bytes[1] & 0xf0) == 0xf0) return false; // documentation 3fff::/20
            return true;
        }
        return false;
    }

    private static void requirePublicAddress(InetAddress address, String hostname)
        throws UnknownHostException {
        if (!isPublicAddress(address)) {
            throw new UnknownHostException("Destination privée ou réservée refusée : " + hostname);
        }
    }

    private static InetAddress inetAddress(byte[] bytes) {
        try {
            return InetAddress.getByAddress(bytes);
        } catch (UnknownHostException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static byte[] buildQuery(String hostname, int recordType) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        int id = RANDOM.nextInt(0x10000);
        writeU16(output, id);
        writeU16(output, 0x0100); // recursion desired
        writeU16(output, 1);      // one question
        writeU16(output, 0);
        writeU16(output, 0);
        writeU16(output, 0);

        for (String label : hostname.split("\\.")) {
            byte[] bytes = label.getBytes(StandardCharsets.US_ASCII);
            if (bytes.length == 0 || bytes.length > 63) throw new IOException("Label DNS invalide.");
            output.write(bytes.length);
            output.write(bytes);
        }
        output.write(0);
        writeU16(output, recordType);
        writeU16(output, 1); // IN
        return output.toByteArray();
    }

    private static void parseAnswers(byte[] data, int length, int expectedId,
        int requestedType, Set<InetAddress> output) {
        try {
            if (length < 12 || readU16(data, 0) != expectedId) return;
            int flags = readU16(data, 2);
            if ((flags & 0x8000) == 0 || (flags & 0x7800) != 0
                || (flags & 0x0200) != 0 || (flags & 0x000f) != 0) return;

            int questions = readU16(data, 4);
            int answers = readU16(data, 6);
            if (questions != 1 || answers > 512) return;

            int offset = 12;
            for (int i = 0; i < questions; i++) {
                offset = skipName(data, offset, length);
                if (offset + 4 > length) return;
                offset += 4;
            }

            for (int i = 0; i < answers; i++) {
                offset = skipName(data, offset, length);
                if (offset + 10 > length) return;
                int type = readU16(data, offset);
                int recordClass = readU16(data, offset + 2);
                int dataLength = readU16(data, offset + 8);
                offset += 10;
                if (offset + dataLength > length) return;

                if (recordClass == 1 && type == requestedType
                    && ((type == 1 && dataLength == 4) || (type == 28 && dataLength == 16))) {
                    output.add(InetAddress.getByAddress(Arrays.copyOfRange(data, offset, offset + dataLength)));
                }
                offset += dataLength;
            }
        } catch (Exception ignored) {
            // Malformed or truncated DNS responses are discarded.
        }
    }

    private static int skipName(byte[] data, int offset, int length) throws IOException {
        while (offset < length) {
            int label = data[offset] & 0xff;
            if (label == 0) return offset + 1;
            if ((label & 0xc0) == 0xc0) {
                if (offset + 1 >= length) throw new IOException("Pointeur DNS tronqué.");
                return offset + 2;
            }
            if ((label & 0xc0) != 0 || offset + 1 + label > length) {
                throw new IOException("Nom DNS invalide.");
            }
            offset += 1 + label;
        }
        throw new IOException("Nom DNS tronqué.");
    }

    private static void writeU16(ByteArrayOutputStream output, int value) {
        output.write((value >>> 8) & 0xff);
        output.write(value & 0xff);
    }

    private static int readU16(byte[] data, int offset) {
        return ((data[offset] & 0xff) << 8) | (data[offset + 1] & 0xff);
    }
}
