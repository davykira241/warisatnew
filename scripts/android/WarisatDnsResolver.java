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

import okhttp3.Dns;

/**
 * WariSat-scoped DNS policy for the native streaming proxy.
 *
 * Order: Google Public DNS (8.8.8.8), the configured LAN DNS (192.168.1.254)
 * only when the active Android network is Wi-Fi and has a matching route,
 * then Android's configured resolver (including Private DNS/VPN policy).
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

    private final Context context;

    public WarisatDnsResolver(Context context) {
        this.context = context == null ? null : context.getApplicationContext();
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

        List<InetAddress> google = queryServer(inetAddress(GOOGLE_DNS), asciiHost);
        if (!google.isEmpty()) return validateAnswers(google, host);

        if (isLanDnsReachable()) {
            List<InetAddress> lan = queryServer(inetAddress(LAN_DNS), asciiHost);
            if (!lan.isEmpty()) return validateAnswers(lan, host);
        }

        try {
            List<InetAddress> system = Dns.SYSTEM.lookup(asciiHost);
            if (system != null && !system.isEmpty()) return validateAnswers(system, host);
        } catch (UnknownHostException ignored) {
            // The Android resolver is the final fallback, not the primary resolver.
        }

        throw new UnknownHostException("Résolution DNS impossible pour " + host
            + " (Google DNS, DNS local si disponible, puis DNS Android).");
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
