package __PACKAGE_NAME__;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;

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
 * WariSat-scoped DNS fallback for media and WebView requests that Android
 * cannot resolve. Normal WebView traffic keeps the native Android network path.
 *
 * Order: Google DNS first (DoH via dns.google, then UDP/53 to 8.8.8.8),
 * followed only by the configured LAN DNS (192.168.1.254) when its Wi-Fi
 * route is reachable. No Cloudflare or Android-system DNS fallback is used.
 *
 * Every answer is checked before it can be used for an outbound connection.
 */
public final class WarisatDnsResolver implements Dns {
    private static final int DNS_PORT = 53;
    private static final int DNS_TIMEOUT_MS = 1800;
    private static final int MAX_PACKET_SIZE = 4096;
    // Keep successful answers briefly to avoid repeating DoH/UDP handshakes
    // for consecutive connections to the same stream/CDN host.
    private static final long DNS_CACHE_TTL_MS = 15_000L;
    private static final int DNS_CACHE_MAX_ENTRIES = 256;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final byte[] GOOGLE_DNS = new byte[] { 8, 8, 8, 8 };
    private static final byte[] LAN_DNS = new byte[] { (byte) 192, (byte) 168, 1, (byte) 254 };
    private static final long SYSTEM_DNS_SUCCESS_TTL_MS = 5000L;
    private static final long SYSTEM_DNS_FAILURE_TTL_MS = 1500L;

    // Fixed-IP bootstrap keeps DoH usable even when the mobile carrier DNS fails.
    private static final OkHttpClient GOOGLE_DOH_CLIENT = createDohClient(
        "dns.google",
        new byte[][] {
            new byte[] { 8, 8, 8, 8 },
            new byte[] { 8, 8, 4, 4 }
        }
    );
    private final Context context;
    private final ConcurrentHashMap<String, SystemDnsProbe> systemDnsProbeCache =
        new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, DnsCacheEntry> resolvedDnsCache =
        new ConcurrentHashMap<>();

    public WarisatDnsResolver(Context context) {
        this.context = context == null ? null : context.getApplicationContext();
    }

    private static OkHttpClient createDohClient(String resolverHost, byte[][] bootstrapAddresses) {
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
            .connectTimeout(2500, TimeUnit.MILLISECONDS)
            .readTimeout(2500, TimeUnit.MILLISECONDS)
            .callTimeout(4000, TimeUnit.MILLISECONDS)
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

        String cacheKey = asciiHost.toLowerCase(java.util.Locale.ROOT);
        long cacheNow = android.os.SystemClock.elapsedRealtime();
        DnsCacheEntry cached = resolvedDnsCache.get(cacheKey);
        if (isDnsCacheEntryValid(cached, cacheNow)) {
            // Revalidate cached values as a defence-in-depth check before connecting.
            return validateAnswers(cached.addresses, host);
        }
        if (cached != null) resolvedDnsCache.remove(cacheKey, cached);

        // Ordre DNS WariSat demandé : Google en premier, puis uniquement
        // le DNS du routeur 192.168.1.254 lorsqu'il est joignable en Wi-Fi.
        // Google DoH (bootstrappé par 8.8.8.8) puis Google UDP/53.
        List<InetAddress> googleDoh = queryDoh(asciiHost, "dns.google", "resolve", GOOGLE_DOH_CLIENT);
        if (!googleDoh.isEmpty()) return validateAndCacheAnswers(cacheKey, host, googleDoh);

        // Compatibilité avec les anciens réseaux qui laissent passer UDP/53.
        List<InetAddress> google = queryServer(inetAddress(GOOGLE_DNS), asciiHost);
        if (!google.isEmpty()) return validateAndCacheAnswers(cacheKey, host, google);

        // Android may report a VPN as the active network even while Wi-Fi is
        // connected underneath it. Find the actual Wi-Fi Network that can route
        // to 192.168.1.254, then bind the LAN DNS socket to that Network.
        Network lanNetwork = findLanDnsNetwork();
        if (lanNetwork != null) {
            List<InetAddress> lan = queryServer(inetAddress(LAN_DNS), asciiHost, lanNetwork);
            if (!lan.isEmpty()) {
                android.util.Log.i("WariSat-DNS", "Réponse DNS obtenue via le routeur Wi-Fi 192.168.1.254 pour " + host);
                return validateAndCacheAnswers(cacheKey, host, lan);
            }
            android.util.Log.w("WariSat-DNS", "Le DNS du routeur 192.168.1.254 n'a pas répondu pour " + host);
        } else {
            android.util.Log.d("WariSat-DNS", "Aucun réseau Wi-Fi avec route vers 192.168.1.254 ; DNS local ignoré.");
        }

        throw new UnknownHostException("Résolution DNS impossible pour " + host
            + " (Google DoH/UDP, puis DNS local Wi-Fi 192.168.1.254).");
    }

    static final class DnsCacheEntry {
        final List<InetAddress> addresses;
        final long expiresAtElapsedRealtime;

        DnsCacheEntry(List<InetAddress> addresses, long expiresAtElapsedRealtime) {
            this.addresses = addresses;
            this.expiresAtElapsedRealtime = expiresAtElapsedRealtime;
        }
    }

    static boolean isDnsCacheEntryValid(DnsCacheEntry entry, long nowElapsedRealtime) {
        return entry != null && entry.addresses != null && !entry.addresses.isEmpty()
            && entry.expiresAtElapsedRealtime > nowElapsedRealtime;
    }

    private List<InetAddress> validateAndCacheAnswers(String cacheKey, String hostname,
        List<InetAddress> answers) throws UnknownHostException {
        List<InetAddress> safe = validateAnswers(answers, hostname);
        List<InetAddress> immutable = java.util.Collections.unmodifiableList(new ArrayList<>(safe));
        long expiresAt = android.os.SystemClock.elapsedRealtime() + DNS_CACHE_TTL_MS;
        resolvedDnsCache.put(cacheKey, new DnsCacheEntry(immutable, expiresAt));
        trimResolvedDnsCache();
        return safe;
    }

    private void trimResolvedDnsCache() {
        long now = android.os.SystemClock.elapsedRealtime();
        for (String key : resolvedDnsCache.keySet()) {
            DnsCacheEntry entry = resolvedDnsCache.get(key);
            if (entry != null && !isDnsCacheEntryValid(entry, now)) {
                resolvedDnsCache.remove(key, entry);
            }
        }
        while (resolvedDnsCache.size() > DNS_CACHE_MAX_ENTRIES) {
            String keyToEvict = null;
            for (String key : resolvedDnsCache.keySet()) {
                keyToEvict = key;
                break;
            }
            if (keyToEvict == null) break;
            resolvedDnsCache.remove(keyToEvict);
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
        return queryServer(server, hostname, null);
    }

    private List<InetAddress> queryServer(InetAddress server, String hostname, Network network) {
        Set<InetAddress> addresses = new LinkedHashSet<>();
        queryRecord(server, hostname, 1, addresses, network);
        queryRecord(server, hostname, 28, addresses, network);
        return new ArrayList<>(addresses);
    }

    private void queryRecord(InetAddress server, String hostname, int recordType,
        Set<InetAddress> output, Network network) {
        final byte[] query;
        try {
            query = buildQuery(hostname, recordType);
        } catch (IOException error) {
            return;
        }

        try (DatagramSocket socket = new DatagramSocket(null)) {
            // Bind only the configured LAN resolver query to the Wi-Fi network.
            // Google UDP keeps the operating system's normal selected network.
            if (network != null) network.bindSocket(socket);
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

    private Network findLanDnsNetwork() {
        if (context == null) return null;
        try {
            ConnectivityManager manager =
                (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (manager == null) return null;

            InetAddress router = inetAddress(LAN_DNS);
            LinkedHashSet<Network> candidates = new LinkedHashSet<>();
            Network active = manager.getActiveNetwork();
            if (active != null) candidates.add(active);

            // Do not assume the VPN is the only available network. Android can
            // keep the underlying Wi-Fi Network available while the VPN is active.
            Network[] available = manager.getAllNetworks();
            if (available != null) {
                for (Network network : available) {
                    if (network != null) candidates.add(network);
                }
            }

            Network vpnWifiFallback = null;
            for (Network network : candidates) {
                NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
                if (capabilities == null
                    || !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                    continue;
                }

                LinkProperties properties = manager.getLinkProperties(network);
                if (properties == null || properties.getRoutes() == null) continue;
                boolean hasRouterRoute = false;
                for (RouteInfo route : properties.getRoutes()) {
                    if (route != null && route.matches(router)) {
                        hasRouterRoute = true;
                        break;
                    }
                }
                if (!hasRouterRoute) continue;

                // Prefer the physical Wi-Fi network. Some Android VPNs expose
                // their underlying transport as WIFI + VPN on the VPN Network.
                // Keep that as a last attempt rather than discarding it entirely.
                if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    if (vpnWifiFallback == null) vpnWifiFallback = network;
                    continue;
                }
                return network;
            }
            return vpnWifiFallback;
        } catch (Exception error) {
            android.util.Log.w("WariSat-DNS",
                "Impossible d'identifier le réseau Wi-Fi pour le DNS local : " + error.getMessage());
        }
        return null;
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
