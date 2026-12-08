package ee.forgr.capacitor_inappbrowser;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.UnknownHostException;
import java.net.IDN;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.dnsoverhttps.DnsOverHttps;

/**
 * DNS resolver for WariSat's native request path.
 *
 * It queries Google Public DNS and the user's common LAN gateway directly over UDP,
 * then falls back to Android's configured resolver. It is scoped to WariSat's native
 * HTTP clients and does not change the device-wide DNS or VPN settings.
 */
public final class WarisatDnsResolver implements Dns {
    private static final int DNS_PORT = 53;
    private static final int DNS_TIMEOUT_MS = 1200;
    private static final int MAX_PACKET_SIZE = 4096;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final List<InetAddress> DNS_SERVERS = createServers();

    // HTTPS DNS is tried first because some mobile operators filter direct UDP/53.
    // The literal IP avoids needing DNS to reach the DNS-over-HTTPS endpoint itself.
    private static final OkHttpClient DOH_TRANSPORT = new OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .writeTimeout(4, TimeUnit.SECONDS)
        .callTimeout(6, TimeUnit.SECONDS)
        .build();
    private static final Dns DNS_OVER_HTTPS = new DnsOverHttps.Builder()
        .client(DOH_TRANSPORT)
        .url(HttpUrl.get("https://1.1.1.1/dns-query"))
        .post(true)
        .build();

    private static final OkHttpClient HTTP_CLIENT = new OkHttpClient.Builder()
        .dns(new WarisatDnsResolver())
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build();

    private static List<InetAddress> createServers() {
        List<InetAddress> servers = new ArrayList<>();
        try { servers.add(InetAddress.getByAddress(new byte[] { 8, 8, 8, 8 })); } catch (Exception ignored) {}
        try { servers.add(InetAddress.getByAddress(new byte[] { (byte) 192, (byte) 168, 1, (byte) 254 })); } catch (Exception ignored) {}
        return servers;
    }

    public static OkHttpClient httpClient() {
        return HTTP_CLIENT;
    }

    @Override
    public List<InetAddress> lookup(String hostname) throws UnknownHostException {
        if (hostname == null || hostname.trim().isEmpty()) {
            throw new UnknownHostException("Hostname vide");
        }
        String host = hostname.trim();
        if (host.indexOf(':') >= 0 || host.matches("\\d{1,3}(\\.\\d{1,3}){3}")) {
            return List.of(InetAddress.getByName(host));
        }

        String asciiHost;
        try {
            asciiHost = IDN.toASCII(host, IDN.USE_STD3_ASCII_RULES);
        } catch (IllegalArgumentException error) {
            throw new UnknownHostException("Nom de domaine invalide: " + host);
        }

        // First try Cloudflare DNS-over-HTTPS (TCP/443), which usually works on
        // cellular networks where arbitrary UDP/53 traffic may be filtered.
        try {
            List<InetAddress> secure = DNS_OVER_HTTPS.lookup(asciiHost);
            if (secure != null && !secure.isEmpty()) return secure;
        } catch (UnknownHostException | RuntimeException ignored) {
            // Continue with the explicitly requested public and LAN DNS resolvers.
        }

        Set<InetAddress> resolved = new LinkedHashSet<>();
        for (InetAddress server : DNS_SERVERS) {
            queryServer(server, asciiHost, 1, resolved);
            queryServer(server, asciiHost, 28, resolved);
            if (!resolved.isEmpty()) return new ArrayList<>(resolved);
        }

        try {
            List<InetAddress> system = Dns.SYSTEM.lookup(host);
            if (system != null && !system.isEmpty()) return system;
        } catch (UnknownHostException ignored) {
            // Report a useful failure after all configured resolvers have been attempted.
        }
        throw new UnknownHostException("Impossible de résoudre " + host + " via 8.8.8.8, 192.168.1.254 ou le DNS système");
    }

    private static void queryServer(InetAddress server, String hostname, int recordType, Set<InetAddress> output) {
        byte[] query;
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
            // Try the next record type/server, then Android's configured DNS.
        }
    }

    private static byte[] buildQuery(String hostname, int recordType) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int id = RANDOM.nextInt(0x10000);
        writeU16(out, id);
        writeU16(out, 0x0100); // recursion desired
        writeU16(out, 1);      // one question
        writeU16(out, 0);
        writeU16(out, 0);
        writeU16(out, 0);
        for (String label : hostname.split("\\.")) {
            byte[] bytes = label.getBytes(StandardCharsets.US_ASCII);
            if (bytes.length == 0 || bytes.length > 63) throw new IOException("Invalid DNS label");
            out.write(bytes.length);
            out.write(bytes);
        }
        out.write(0);
        writeU16(out, recordType);
        writeU16(out, 1); // IN
        return out.toByteArray();
    }

    private static void writeU16(ByteArrayOutputStream out, int value) {
        out.write((value >>> 8) & 0xff);
        out.write(value & 0xff);
    }

    private static int readU16(byte[] data, int offset) {
        return ((data[offset] & 0xff) << 8) | (data[offset + 1] & 0xff);
    }

    private static int skipName(byte[] data, int offset, int length) throws IOException {
        while (offset < length) {
            int label = data[offset] & 0xff;
            if (label == 0) return offset + 1;
            if ((label & 0xc0) == 0xc0) {
                if (offset + 1 >= length) throw new IOException("Invalid DNS compression pointer");
                return offset + 2;
            }
            if ((label & 0xc0) != 0 || offset + 1 + label > length) throw new IOException("Invalid DNS label");
            offset += 1 + label;
        }
        throw new IOException("Truncated DNS name");
    }

    private static void parseAnswers(byte[] data, int length, int expectedId, int requestedType, Set<InetAddress> output) {
        try {
            if (length < 12 || readU16(data, 0) != expectedId || (data[2] & 0x80) == 0 || (data[3] & 0x0f) != 0) return;
            int questions = readU16(data, 4);
            int answers = readU16(data, 6);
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
                if (recordClass == 1 && type == requestedType && type == 1 && dataLength == 4) {
                    output.add(InetAddress.getByAddress(java.util.Arrays.copyOfRange(data, offset, offset + 4)));
                } else if (recordClass == 1 && type == requestedType && type == 28 && dataLength == 16) {
                    output.add(InetAddress.getByAddress(java.util.Arrays.copyOfRange(data, offset, offset + 16)));
                }
                offset += dataLength;
            }
        } catch (Exception ignored) {
            // Ignore malformed responses and continue with the next DNS source.
        }
    }
}
