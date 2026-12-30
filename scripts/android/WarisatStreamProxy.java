package __PACKAGE_NAME__;

import android.content.Context;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PushbackInputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import okhttp3.Authenticator;
import okhttp3.Headers;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okhttp3.Route;
import org.json.JSONObject;

/**
 * Loopback-only HTTP and authenticated SOCKS5 proxy used by WariSat.
 *
 * HTTP requests are relayed through a DNS-checked OkHttp client. CONNECT and
 * SOCKS5 tunnels keep TLS end-to-end; every destination is resolved and
 * checked against private/reserved address ranges before it is connected.
 */
public final class WarisatStreamProxy {
    private static final int MAX_HEADER_BYTES = 32 * 1024;
    private static final int STREAM_BUFFER_SIZE = 64 * 1024;
    private static final int MAX_CONNECTIONS = 32;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final String SOCKS_USERNAME = "warisat";
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Set<String> HOP_BY_HOP_HEADERS;
    private static final InetAddress LOOPBACK = loopbackAddress();
    private static volatile WarisatStreamProxy sharedInstance;

    static {
        Set<String> names = new HashSet<>();
        Collections.addAll(names, "connection", "proxy-connection", "proxy-authorization",
            "proxy-authenticate", "keep-alive", "te", "trailer", "transfer-encoding",
            "upgrade", "host");
        HOP_BY_HOP_HEADERS = Collections.unmodifiableSet(names);
    }

    private final WarisatDnsResolver dnsResolver;
    private final OkHttpClient upstreamClient;
    private final Set<Socket> activeSockets = Collections.synchronizedSet(new HashSet<>());
    private final AtomicInteger activeConnections = new AtomicInteger();

    private volatile ServerSocket serverSocket;
    private volatile Thread acceptThread;
    private volatile boolean running;
    private volatile String accessToken;
    private volatile int port;
    private volatile boolean socksHttpAllowed = false;
    private volatile OkHttpClient webViewProxyClient;

    public WarisatStreamProxy(Context context) {
        dnsResolver = new WarisatDnsResolver(context);
        upstreamClient = new OkHttpClient.Builder()
            .dns(dnsResolver)
            .proxy(Proxy.NO_PROXY)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .build();
    }

    public static WarisatStreamProxy getInstance(Context context) {
        synchronized (WarisatStreamProxy.class) {
            if (sharedInstance == null) sharedInstance = new WarisatStreamProxy(context);
            return sharedInstance;
        }
    }

    public static void releaseShared() {
        synchronized (WarisatStreamProxy.class) {
            if (sharedInstance != null) {
                sharedInstance.close();
                sharedInstance = null;
            }
        }
    }

    public synchronized void start() throws IOException {
        if (running && serverSocket != null && !serverSocket.isClosed()) return;

        ServerSocket listener = new ServerSocket();
        listener.setReuseAddress(false);
        listener.bind(new InetSocketAddress(LOOPBACK, 0), MAX_CONNECTIONS);
        serverSocket = listener;
        port = listener.getLocalPort();
        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        accessToken = android.util.Base64.encodeToString(
            secret, android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP | android.util.Base64.NO_PADDING
        );
        running = true;

        acceptThread = new Thread(this::acceptLoop, "WariSat-streamProxy-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    public boolean isRunning() {
        ServerSocket listener = serverSocket;
        return running && listener != null && !listener.isClosed();
    }

    public int getPort() {
        return port;
    }

    public String getSocksUsername() {
        return SOCKS_USERNAME;
    }

    public String getSocksPassword() {
        String token = accessToken;
        if (!isRunning() || token == null) {
            throw new IllegalStateException("streamProxy SOCKS5 n’est pas démarré.");
        }
        return token;
    }

    /** Enables conventional cleartext HTTP ports only after explicit user consent. */
    public void setSocksHttpAllowed(boolean allowed) {
        socksHttpAllowed = allowed;
    }

    public Proxy createProxy() {
        if (!isRunning()) throw new IllegalStateException("streamProxy n’est pas démarré.");
        return new Proxy(Proxy.Type.HTTP, new InetSocketAddress(LOOPBACK, port));
    }

    public Authenticator createProxyAuthenticator() {
        return new Authenticator() {
            @Override
            public Request authenticate(Route route, Response response) {
                if (responseCount(response) > 1 || accessToken == null) return null;
                return response.request().newBuilder()
                    .header("Proxy-Authorization", "Bearer " + accessToken)
                    .build();
            }
        };
    }

    /**
     * Intercepts only a media request from Capgo's managed WebView.
     * Relative HLS/DASH resources are requested by WebView at their original
     * URLs, so every manifest, segment and key request can be checked in turn.
     */
    public WebResourceResponse interceptMediaRequest(WebResourceRequest request) {
        if (request == null || request.getUrl() == null) return null;
        String method = request.getMethod() == null ? "GET" : request.getMethod().toUpperCase(Locale.ROOT);
        if (!"GET".equals(method) && !"HEAD".equals(method)) return null;

        String currentUrl = request.getUrl().toString();
        try {
            URI parsed = new URI(currentUrl);
            if (!"http".equalsIgnoreCase(parsed.getScheme()) && !"https".equalsIgnoreCase(parsed.getScheme())) {
                return null;
            }
            dnsResolver.markMediaHost(parsed.getHost());
            start();
            OkHttpClient client = getWebViewProxyClient();

            Map<String, String> forwardedHeaders = new LinkedHashMap<>();
            Map<String, String> requestHeaders = request.getRequestHeaders();
            if (requestHeaders != null) {
                for (Map.Entry<String, String> entry : requestHeaders.entrySet()) {
                    String name = entry.getKey();
                    String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
                    if (name == null || entry.getValue() == null || HOP_BY_HOP_HEADERS.contains(lower)
                        || "cookie".equals(lower) || "accept-encoding".equals(lower)
                        || "content-length".equals(lower) || "proxy-authorization".equals(lower)) {
                        continue;
                    }
                    forwardedHeaders.put(name, entry.getValue());
                }
            }

            String originalScheme = parsed.getScheme();
            String originalHost = parsed.getHost();
            int originalPort = parsed.getPort() >= 0 ? parsed.getPort()
                : ("https".equalsIgnoreCase(originalScheme) ? 443 : 80);
            for (int redirect = 0; redirect <= 5; redirect++) {
                Request.Builder builder = new Request.Builder().url(currentUrl).method(method, null);
                for (Map.Entry<String, String> entry : forwardedHeaders.entrySet()) {
                    builder.header(entry.getKey(), entry.getValue());
                }
                // Let OkHttp negotiate gzip/br-compatible upstream compression where applicable.
                // Requests carrying Range remain uncompressed by OkHttp automatically.

                String cookies = CookieManager.getInstance().getCookie(currentUrl);
                if (cookies != null && !cookies.trim().isEmpty()) builder.header("Cookie", cookies);
                else builder.removeHeader("Cookie");

                Response response = client.newCall(builder.build()).execute();
                saveResponseCookies(currentUrl, response);

                int code = response.code();
                String location = response.header("Location");
                if (isRedirect(code) && location != null && redirect < 5) {
                    String nextUrl = new URL(new URL(currentUrl), location).toExternalForm();
                    URI nextUri = new URI(nextUrl);
                    dnsResolver.markMediaHost(nextUri.getHost());
                    if (!"http".equalsIgnoreCase(nextUri.getScheme())
                        && !"https".equalsIgnoreCase(nextUri.getScheme())) {
                        response.close();
                        return createFailureResponse(502, "Redirection vers un protocole interdit.");
                    }
                    int nextPort = nextUri.getPort() >= 0 ? nextUri.getPort()
                        : ("https".equalsIgnoreCase(nextUri.getScheme()) ? 443 : 80);
                    boolean sameOrigin = originalHost != null && nextUri.getHost() != null
                        && originalHost.equalsIgnoreCase(nextUri.getHost())
                        && originalPort == nextPort
                        && originalScheme.equalsIgnoreCase(nextUri.getScheme());
                    if (!sameOrigin) {
                        removeHeaderIgnoreCase(forwardedHeaders, "Authorization");
                        removeHeaderIgnoreCase(forwardedHeaders, "Cookie");
                    }
                    response.close();
                    currentUrl = nextUrl;
                    continue;
                }
                if (isRedirect(code) && location != null) {
                    response.close();
                    return createFailureResponse(502, "Trop de redirections.");
                }
                return toWebResourceResponse(response, method);
            }
            return createFailureResponse(502, "Trop de redirections.");
        } catch (Exception error) {
            android.util.Log.w("WariSat-streamProxy", "Échec du proxy média : " + error.getMessage());
            return createFailureResponse(502, "Flux média inaccessible.");
        }
    }

    /**
     * Uses WariSat DNS for main-frame GET/HEAD navigations and for subresources
     * only when Android's configured resolver cannot resolve their host.
     * Other traffic stays on WebView's native networking path.
     */
    public WebResourceResponse interceptDnsFallbackRequest(WebResourceRequest request) {
        if (request == null || request.getUrl() == null) return null;
        String method = request.getMethod() == null ? "GET" : request.getMethod().toUpperCase(Locale.ROOT);
        String originalUrl = request.getUrl().toString();

        try {
            URI originalUri = new URI(originalUrl);
            String scheme = originalUri.getScheme() == null ? "" : originalUri.getScheme();
            String host = originalUri.getHost();
            boolean mainFrame = request.isForMainFrame();
            // Keep Chromium's native fast path (connection pooling/cache) whenever
            // Android DNS resolves the host. WariSat DNS is only a fallback on failure.
            boolean systemResolved = host != null && dnsResolver.isSystemResolvable(host);
            if (!shouldAttemptDnsFallback(scheme, method, mainFrame, systemResolved)) return null;

            Map<String, String> forwardedHeaders = new LinkedHashMap<>();
            Map<String, String> requestHeaders = request.getRequestHeaders();
            if (requestHeaders != null) {
                for (Map.Entry<String, String> entry : requestHeaders.entrySet()) {
                    String name = entry.getKey();
                    String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
                    if (name == null || entry.getValue() == null || HOP_BY_HOP_HEADERS.contains(lower)
                        || "cookie".equals(lower) || "accept-encoding".equals(lower)
                        || "content-length".equals(lower) || "proxy-authorization".equals(lower)) {
                        continue;
                    }
                    forwardedHeaders.put(name, entry.getValue());
                }
            }

            String currentUrl = originalUrl;
            String originalHost = originalUri.getHost();
            int originalPort = originalUri.getPort() >= 0 ? originalUri.getPort()
                : ("https".equalsIgnoreCase(scheme) ? 443 : 80);

            for (int redirect = 0; redirect <= 5; redirect++) {
                Request.Builder builder = new Request.Builder().url(currentUrl).method(method, null);
                for (Map.Entry<String, String> entry : forwardedHeaders.entrySet()) {
                    builder.header(entry.getKey(), entry.getValue());
                }
                // Let OkHttp negotiate gzip/br-compatible upstream compression where applicable.
                // Requests carrying Range remain uncompressed by OkHttp automatically.

                String cookies = CookieManager.getInstance().getCookie(currentUrl);
                if (cookies != null && !cookies.trim().isEmpty()) builder.header("Cookie", cookies);
                else builder.removeHeader("Cookie");

                Response response = upstreamClient.newCall(builder.build()).execute();
                saveResponseCookies(currentUrl, response);
                int code = response.code();
                String location = response.header("Location");

                if (isRedirect(code) && location != null) {
                    final String nextUrl;
                    try {
                        nextUrl = new URL(new URL(currentUrl), location).toExternalForm();
                        URI nextUri = new URI(nextUrl);
                        if (!"http".equalsIgnoreCase(nextUri.getScheme())
                            && !"https".equalsIgnoreCase(nextUri.getScheme())) {
                            response.close();
                            return createFailureResponse(502, "Redirection vers un protocole interdit.");
                        }
                        if (mainFrame) {
                            response.close();
                            // WebResourceResponse rejects HTTP 3xx status codes. A tiny
                            // replace-navigation page makes WebView issue a fresh request
                            // for the redirect target, which re-enters this DNS hook.
                            return createNavigationRedirectResponse(nextUrl);
                        }

                        int nextPort = nextUri.getPort() >= 0 ? nextUri.getPort()
                            : ("https".equalsIgnoreCase(nextUri.getScheme()) ? 443 : 80);
                        boolean sameOrigin = originalHost != null && nextUri.getHost() != null
                            && originalHost.equalsIgnoreCase(nextUri.getHost())
                            && originalPort == nextPort
                            && scheme.equalsIgnoreCase(nextUri.getScheme());
                        if (!sameOrigin) {
                            removeHeaderIgnoreCase(forwardedHeaders, "Authorization");
                            removeHeaderIgnoreCase(forwardedHeaders, "Cookie");
                        }
                    } catch (Exception invalidRedirect) {
                        response.close();
                        return createFailureResponse(502, "Adresse de redirection invalide.");
                    }

                    response.close();
                    if (redirect == 5) return createFailureResponse(502, "Trop de redirections.");
                    currentUrl = nextUrl;
                    continue;
                }

                android.util.Log.i("WariSat-DNS",
                    "DNS WariSat appliqué à " + (mainFrame ? "la navigation" : "une ressource") + " : " + host);
                return toWebResourceResponse(response, method);
            }
            return createFailureResponse(502, "Trop de redirections.");
        } catch (Exception error) {
            android.util.Log.w("WariSat-DNS",
                "Secours DNS indisponible pour " + originalUrl + " : " + error.getMessage());
            // Fail open: allow Chromium to retry using its native network path.
            return null;
        }
    }

    private static WebResourceResponse createNavigationRedirectResponse(String targetUrl) {
        String htmlTarget = targetUrl.replace("&", "&amp;").replace("\"", "&quot;")
            .replace("<", "&lt;").replace(">", "&gt;");
        String html = "<!doctype html><html><head><meta charset=\"utf-8\">"
            + "<meta http-equiv=\"refresh\" content=\"0;url=" + htmlTarget + "\">"
            + "<script>window.location.replace(" + JSONObject.quote(targetUrl) + ");</script>"
            + "</head><body></body></html>";
        byte[] body = html.getBytes(StandardCharsets.UTF_8);
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "text/html; charset=utf-8");
        headers.put("Cache-Control", "no-store");
        headers.put("Content-Length", String.valueOf(body.length));
        return new WebResourceResponse("text/html", "UTF-8", 200, "OK",
            headers, new ByteArrayInputStream(body));
    }

    static boolean shouldAttemptDnsFallback(String scheme, String method,
        boolean mainFrame, boolean systemDnsResolved) {
        if (scheme == null || method == null) return false;
        String normalizedScheme = scheme.toLowerCase(Locale.ROOT);
        String normalizedMethod = method.toUpperCase(Locale.ROOT);
        if (!"http".equals(normalizedScheme) && !"https".equals(normalizedScheme)) return false;
        if (!"GET".equals(normalizedMethod) && !"HEAD".equals(normalizedMethod)) return false;
        return !systemDnsResolved;
    }

    private synchronized OkHttpClient getWebViewProxyClient() throws IOException {
        if (webViewProxyClient != null) return webViewProxyClient;
        start();
        webViewProxyClient = new OkHttpClient.Builder()
            .proxy(createProxy())
            .proxyAuthenticator(createProxyAuthenticator())
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .build();
        return webViewProxyClient;
    }

    private static boolean isRedirect(int code) {
        return code == 301 || code == 302 || code == 303 || code == 307 || code == 308;
    }

    private static void removeHeaderIgnoreCase(Map<String, String> headers, String name) {
        String found = null;
        for (String key : headers.keySet()) {
            if (key.equalsIgnoreCase(name)) { found = key; break; }
        }
        if (found != null) headers.remove(found);
    }

    private static void saveResponseCookies(String url, Response response) {
        try {
            List<String> cookies = response.headers("Set-Cookie");
            if (cookies.isEmpty()) return;
            CookieManager manager = CookieManager.getInstance();
            for (String cookie : cookies) manager.setCookie(url, cookie);
            manager.flush();
        } catch (Exception ignored) {
            // Cookie storage is optional for public streams.
        }
    }

    private static WebResourceResponse toWebResourceResponse(Response response, String method) {
        String contentType = response.header("Content-Type");
        String mimeType = "application/octet-stream";
        String encoding = null;
        if (contentType != null) {
            String[] fields = contentType.split(";");
            if (fields.length > 0 && !fields[0].trim().isEmpty()) mimeType = fields[0].trim();
            for (int i = 1; i < fields.length; i++) {
                String field = fields[i].trim();
                if (field.toLowerCase(Locale.ROOT).startsWith("charset=")) {
                    encoding = field.substring("charset=".length()).replace("\"", "").trim();
                }
            }
        }

        Map<String, String> responseHeaders = new LinkedHashMap<>();
        String[] allowed = new String[] {
            "Accept-Ranges", "Cache-Control", "Content-Disposition", "Content-Length",
            "Content-Range", "ETag", "Expires", "Last-Modified", "Vary",
            "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials",
            "Access-Control-Allow-Headers", "Access-Control-Allow-Methods",
            "Access-Control-Max-Age", "Access-Control-Allow-Private-Network",
            "Access-Control-Expose-Headers", "Timing-Allow-Origin", "Location", "Refresh",
            "Content-Security-Policy", "Content-Security-Policy-Report-Only",
            "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy",
            "Cross-Origin-Resource-Policy", "Cross-Origin-Opener-Policy",
            "Cross-Origin-Embedder-Policy", "Permissions-Policy"
        };
        for (String name : allowed) {
            String value = response.header(name);
            if (value != null) responseHeaders.put(name, value);
        }

        ResponseBody body = response.body();
        InputStream stream = new ByteArrayInputStream(new byte[0]);
        if (!"HEAD".equals(method) && body != null) {
            InputStream source = body.byteStream();
            final Response owner = response;
            stream = new FilterInputStream(source) {
                @Override
                public void close() throws IOException {
                    try { super.close(); } finally { owner.close(); }
                }
            };
        } else {
            response.close();
        }

        String reason = response.message();
        if (reason == null || reason.trim().isEmpty()) reason = "OK";
        return new WebResourceResponse(mimeType, encoding, response.code(), reason,
            responseHeaders, stream);
    }

    private static WebResourceResponse createFailureResponse(int code, String message) {
        byte[] bytes = message.getBytes(StandardCharsets.UTF_8);
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "text/plain; charset=utf-8");
        headers.put("Content-Length", String.valueOf(bytes.length));
        return new WebResourceResponse("text/plain", "UTF-8", code,
            code == 502 ? "Bad Gateway" : "Forbidden", headers,
            new ByteArrayInputStream(bytes));
    }

    public synchronized void close() {
        running = false;
        accessToken = null;
        webViewProxyClient = null;
        ServerSocket listener = serverSocket;
        serverSocket = null;
        port = 0;
        if (listener != null) {
            try { listener.close(); } catch (IOException ignored) {}
        }
        synchronized (activeSockets) {
            for (Socket socket : new ArrayList<>(activeSockets)) closeQuietly(socket);
            activeSockets.clear();
        }
    }

    private void acceptLoop() {
        while (running) {
            Socket client = null;
            try {
                ServerSocket listener = serverSocket;
                if (listener == null) break;
                client = listener.accept();

                InetAddress peer = client.getInetAddress();
                if (peer == null || !peer.isLoopbackAddress()) {
                    sendError(client, 403, "Connexion locale uniquement.");
                    closeQuietly(client);
                    continue;
                }

                int count = activeConnections.incrementAndGet();
                if (count > MAX_CONNECTIONS) {
                    activeConnections.decrementAndGet();
                    sendError(client, 503, "Trop de connexions simultanées.");
                    closeQuietly(client);
                    continue;
                }

                activeSockets.add(client);
                final Socket accepted = client;
                Thread worker = new Thread(() -> {
                    try {
                        handleClient(accepted);
                    } catch (Exception ignored) {
                        // A failed stream is isolated to its own client socket.
                    } finally {
                        activeSockets.remove(accepted);
                        closeQuietly(accepted);
                        activeConnections.decrementAndGet();
                    }
                }, "WariSat-streamProxy-client");
                worker.setDaemon(true);
                worker.start();
            } catch (SocketException closed) {
                if (running) closeQuietly(client);
                break;
            } catch (IOException error) {
                closeQuietly(client);
            }
        }
    }

    private void handleClient(Socket client) throws IOException {
        client.setSoTimeout(15000);
        InputStream rawInput = client.getInputStream();
        OutputStream output = client.getOutputStream();
        int firstByte = rawInput.read();
        if (firstByte < 0) return;
        if (firstByte == 0x05) {
            handleSocks5Client(client, rawInput, output);
            return;
        }

        PushbackInputStream input = new PushbackInputStream(rawInput, 1);
        input.unread(firstByte);
        String requestLine = readLine(input, 8192);
        if (requestLine == null || requestLine.trim().isEmpty()) return;
        String[] requestParts = requestLine.split(" ", 3);
        if (requestParts.length != 3) {
            sendError(output, 400, "Ligne HTTP invalide.");
            return;
        }

        String method = requestParts[0].trim().toUpperCase(Locale.ROOT);
        String target = requestParts[1].trim();
        Map<String, List<String>> headers = readHeaders(input);
        if (headers == null) {
            sendError(output, 431, "En-têtes HTTP trop volumineux ou invalides.");
            return;
        }

        if (!isAuthorized(firstHeader(headers, "proxy-authorization"))) {
            output.write(("HTTP/1.1 407 Proxy Authentication Required\r\n"
                + "Proxy-Authenticate: Bearer realm=\"WariSat streamProxy\"\r\n"
                + "Content-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            output.flush();
            return;
        }

        client.setSoTimeout(0);
        if ("CONNECT".equals(method)) {
            handleConnect(client, output, target);
            return;
        }
        if (!"GET".equals(method) && !"HEAD".equals(method)) {
            sendError(output, 405, "Méthode autorisée : GET ou HEAD.");
            return;
        }
        if (hasPositiveContentLength(headers)) {
            sendError(output, 400, "Corps de requête non autorisé pour un flux.");
            return;
        }

        handleHttpRequest(output, method, target, headers);
    }

    /**
     * SOCKS5 with RFC 1929 username/password auth. Only CONNECT is accepted;
     * DNS is performed by WarisatDnsResolver, then public IPs are checked again
     * immediately before opening the upstream socket.
     */
    private void handleSocks5Client(Socket client, InputStream rawInput, OutputStream rawOutput)
        throws IOException {
        DataInputStream input = new DataInputStream(rawInput);
        DataOutputStream output = new DataOutputStream(rawOutput);

        int version = input.readUnsignedByte();
        int methodCount = input.readUnsignedByte();
        if (version != 5 || methodCount < 1 || methodCount > 32) return;

        boolean supportsPasswordAuth = false;
        for (int i = 0; i < methodCount; i++) {
            if (input.readUnsignedByte() == 0x02) supportsPasswordAuth = true;
        }
        if (!supportsPasswordAuth) {
            output.write(new byte[] { 0x05, (byte) 0xff });
            output.flush();
            return;
        }
        output.write(new byte[] { 0x05, 0x02 });
        output.flush();

        int authVersion = input.readUnsignedByte();
        int usernameLength = input.readUnsignedByte();
        if (authVersion != 1 || usernameLength < 1) {
            output.write(new byte[] { 0x01, 0x01 });
            output.flush();
            return;
        }
        byte[] usernameBytes = new byte[usernameLength];
        input.readFully(usernameBytes);
        int passwordLength = input.readUnsignedByte();
        byte[] passwordBytes = new byte[passwordLength];
        input.readFully(passwordBytes);

        String suppliedUsername = new String(usernameBytes, StandardCharsets.UTF_8);
        String suppliedPassword = new String(passwordBytes, StandardCharsets.UTF_8);
        if (!isSocksAuthorized(suppliedUsername, suppliedPassword)) {
            output.write(new byte[] { 0x01, 0x01 });
            output.flush();
            return;
        }
        output.write(new byte[] { 0x01, 0x00 });
        output.flush();

        int requestVersion = input.readUnsignedByte();
        int command = input.readUnsignedByte();
        int reserved = input.readUnsignedByte();
        int addressType = input.readUnsignedByte();
        if (requestVersion != 5 || command != 1 || reserved != 0) {
            sendSocksReply(output, 0x07);
            return;
        }

        final String host;
        if (addressType == 0x01) {
            byte[] address = new byte[4];
            input.readFully(address);
            host = InetAddress.getByAddress(address).getHostAddress();
        } else if (addressType == 0x04) {
            byte[] address = new byte[16];
            input.readFully(address);
            host = InetAddress.getByAddress(address).getHostAddress();
        } else if (addressType == 0x03) {
            int length = input.readUnsignedByte();
            if (length < 1) {
                sendSocksReply(output, 0x08);
                return;
            }
            byte[] address = new byte[length];
            input.readFully(address);
            host = new String(address, StandardCharsets.UTF_8);
        } else {
            sendSocksReply(output, 0x08);
            return;
        }

        int destinationPort = (input.readUnsignedByte() << 8) | input.readUnsignedByte();
        if (destinationPort < 1 || destinationPort > 65535) {
            sendSocksReply(output, 0x01);
            return;
        }
        if (!socksHttpAllowed && (destinationPort == 80 || destinationPort == 8000
            || destinationPort == 8080 || destinationPort == 8081 || destinationPort == 8888)) {
            sendSocksReply(output, 0x02);
            return;
        }

        final List<InetAddress> addresses;
        try {
            dnsResolver.markMediaHost(host);
            addresses = dnsResolver.lookup(host);
        } catch (Exception dnsError) {
            sendSocksReply(output, 0x04);
            return;
        }

        client.setSoTimeout(0);
        final Socket upstream;
        try {
            upstream = connectToPublicAddress(addresses, destinationPort);
        } catch (IOException connectError) {
            sendSocksReply(output, 0x05);
            return;
        }

        activeSockets.add(upstream);
        try {
            sendSocksReply(output, 0x00);
            relayTunnel(client, upstream);
        } finally {
            activeSockets.remove(upstream);
            closeQuietly(upstream);
        }
    }

    private boolean isSocksAuthorized(String username, String password) {
        String expected = accessToken;
        if (expected == null || username == null || password == null) return false;
        boolean userMatches = constantTimeMatches(SOCKS_USERNAME, username);
        boolean passwordMatches = constantTimeMatches(expected, password);
        return userMatches && passwordMatches;
    }

    static boolean constantTimeMatches(String expected, String supplied) {
        if (expected == null || supplied == null) return false;
        return MessageDigest.isEqual(
            expected.getBytes(StandardCharsets.UTF_8),
            supplied.getBytes(StandardCharsets.UTF_8)
        );
    }

    private static void sendSocksReply(DataOutputStream output, int replyCode) throws IOException {
        output.write(new byte[] {
            0x05, (byte) replyCode, 0x00, 0x01,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00
        });
        output.flush();
    }

    private void handleConnect(Socket client, OutputStream clientOutput, String authority)
        throws IOException {
        HostPort destination = parseAuthority(authority, 443);
        List<InetAddress> addresses = dnsResolver.lookup(destination.host);
        Socket upstream = connectToPublicAddress(addresses, destination.port);
        activeSockets.add(upstream);
        try {
            clientOutput.write(("HTTP/1.1 200 Connection Established\r\n"
                + "Proxy-Agent: WariSat-streamProxy\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            clientOutput.flush();
            relayTunnel(client, upstream);
        } finally {
            activeSockets.remove(upstream);
            closeQuietly(upstream);
        }
    }

    private void handleHttpRequest(OutputStream clientOutput, String method, String rawTarget,
        Map<String, List<String>> incomingHeaders) throws IOException {
        final URI target;
        try {
            target = normalizeTarget(rawTarget, firstHeader(incomingHeaders, "host"));
        } catch (Exception error) {
            sendError(clientOutput, 400, "Adresse HTTP cible invalide.");
            return;
        }

        String scheme = target.getScheme() == null ? "" : target.getScheme().toLowerCase(Locale.ROOT);
        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            sendError(clientOutput, 403, "Protocole cible refusé.");
            return;
        }
        if (target.getHost() == null || target.getHost().trim().isEmpty()
            || target.getUserInfo() != null) {
            sendError(clientOutput, 400, "Hôte cible invalide.");
            return;
        }

        Request.Builder request = new Request.Builder().url(target.toString()).method(method, null);
        boolean hasUserAgent = false;

        for (Map.Entry<String, List<String>> entry : incomingHeaders.entrySet()) {
            String name = entry.getKey();
            if (HOP_BY_HOP_HEADERS.contains(name)) continue;
            if ("content-length".equals(name) || "expect".equals(name)) continue;
            if ("user-agent".equals(name)) hasUserAgent = true;
            for (String value : entry.getValue()) {
                try { request.addHeader(name, value); } catch (IllegalArgumentException ignored) {}
            }
        }

        if (!hasUserAgent) request.header("User-Agent", "WariSat Android streamProxy");
        // If the caller did not choose an encoding, OkHttp adds gzip transparently.
        // Range requests are kept byte-exact by OkHttp's BridgeInterceptor.

        try (Response upstream = upstreamClient.newCall(request.build()).execute()) {
            writeResponse(clientOutput, upstream, method);
        } catch (Exception error) {
            sendError(clientOutput, 502, "Flux distant inaccessible.");
        }
    }

    private void writeResponse(OutputStream output, Response response, String method)
        throws IOException {
        String message = response.message() == null ? "" : response.message().replace("\r", "").replace("\n", "");
        StringBuilder head = new StringBuilder("HTTP/1.1 ")
            .append(response.code()).append(' ').append(message).append("\r\n");

        Headers headers = response.headers();
        for (int i = 0; i < headers.size(); i++) {
            String name = headers.name(i);
            String lower = name.toLowerCase(Locale.ROOT);
            if (HOP_BY_HOP_HEADERS.contains(lower)) continue;
            head.append(name).append(": ").append(headers.value(i)).append("\r\n");
        }
        head.append("Connection: close\r\n\r\n");
        output.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        output.flush();

        if ("HEAD".equals(method) || response.code() == 204 || response.code() == 304) return;
        ResponseBody body = response.body();
        if (body == null) return;

        try (InputStream stream = body.byteStream()) {
            byte[] buffer = new byte[STREAM_BUFFER_SIZE];
            int read;
            while ((read = stream.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
            output.flush();
        }
    }

    private Socket connectToPublicAddress(List<InetAddress> addresses, int destinationPort)
        throws IOException {
        IOException lastError = null;
        for (InetAddress address : addresses) {
            if (!WarisatDnsResolver.isPublicAddress(address)) {
                throw new IOException("Destination privée ou réservée refusée.");
            }
            Socket socket = new Socket();
            try {
                socket.connect(new InetSocketAddress(address, destinationPort), CONNECT_TIMEOUT_MS);
                socket.setTcpNoDelay(true);
                return socket;
            } catch (IOException error) {
                lastError = error;
                closeQuietly(socket);
            }
        }
        throw lastError == null ? new IOException("Aucune adresse publique disponible.") : lastError;
    }

    private void relayTunnel(Socket client, Socket upstream) throws IOException {
        CountDownLatch finished = new CountDownLatch(2);
        Thread clientToServer = new Thread(() ->
            copyAndShutdown(client, upstream, finished), "WariSat-streamProxy-up");
        Thread serverToClient = new Thread(() ->
            copyAndShutdown(upstream, client, finished), "WariSat-streamProxy-down");
        clientToServer.setDaemon(true);
        serverToClient.setDaemon(true);
        clientToServer.start();
        serverToClient.start();

        try {
            finished.await();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IOException("Tunnel interrompu.", error);
        }
    }

    private static void copyAndShutdown(Socket source, Socket destination, CountDownLatch finished) {
        try {
            InputStream input = source.getInputStream();
            OutputStream output = destination.getOutputStream();
            byte[] buffer = new byte[STREAM_BUFFER_SIZE];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
            output.flush();
        } catch (IOException ignored) {
            // A closed half of the tunnel ends only that direction.
        } finally {
            try { destination.shutdownOutput(); } catch (Exception ignored) {}
            finished.countDown();
        }
    }

    private boolean isAuthorized(String supplied) {
        String expected = accessToken;
        if (supplied == null || expected == null) return false;
        byte[] actualBytes = supplied.trim().getBytes(StandardCharsets.UTF_8);
        byte[] expectedBytes = ("Bearer " + expected).getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(actualBytes, expectedBytes);
    }

    private static URI normalizeTarget(String rawTarget, String hostHeader) throws Exception {
        URI parsed = new URI(rawTarget);
        if (parsed.isAbsolute()) return parsed;
        if (hostHeader == null || hostHeader.trim().isEmpty()) {
            throw new IOException("En-tête Host manquant.");
        }
        return new URI("http://" + hostHeader.trim()
            + (rawTarget.startsWith("/") ? rawTarget : "/" + rawTarget));
    }

    private static HostPort parseAuthority(String value, int defaultPort) throws IOException {
        if (value == null || value.trim().isEmpty()) throw new IOException("Destination CONNECT absente.");
        String authority = value.trim();
        String host;
        int port = defaultPort;

        try {
            if (authority.startsWith("[")) {
                int closing = authority.indexOf(']');
                if (closing < 0) throw new IOException("Adresse IPv6 invalide.");
                host = authority.substring(1, closing);
                if (closing + 1 < authority.length()) {
                    if (authority.charAt(closing + 1) != ':') throw new IOException("Port invalide.");
                    port = Integer.parseInt(authority.substring(closing + 2));
                }
            } else {
                int separator = authority.lastIndexOf(':');
                if (separator > 0 && authority.indexOf(':') == separator) {
                    host = authority.substring(0, separator);
                    port = Integer.parseInt(authority.substring(separator + 1));
                } else {
                    host = authority;
                }
            }
        } catch (NumberFormatException error) {
            throw new IOException("Port CONNECT invalide.", error);
        }

        if (host.trim().isEmpty() || port < 1 || port > 65535) {
            throw new IOException("Hôte ou port CONNECT invalide.");
        }
        return new HostPort(host, port);
    }

    private static Map<String, List<String>> readHeaders(InputStream input) throws IOException {
        Map<String, List<String>> headers = new LinkedHashMap<>();
        int total = 0;
        while (true) {
            String line = readLine(input, MAX_HEADER_BYTES);
            if (line == null) return null;
            total += line.length() + 2;
            if (total > MAX_HEADER_BYTES) return null;
            if (line.isEmpty()) return headers;

            int separator = line.indexOf(':');
            if (separator <= 0) return null;
            String name = line.substring(0, separator).trim().toLowerCase(Locale.ROOT);
            String value = line.substring(separator + 1).trim();
            if (!name.matches("[a-z0-9!#$%&'*+.^_|~-]+")) return null;
            if (containsControlCharacters(value)) return null;
            headers.computeIfAbsent(name, ignored -> new ArrayList<>()).add(value);
        }
    }

    private static String readLine(InputStream input, int limit) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        boolean sawCarriageReturn = false;
        while (line.size() <= limit) {
            int next = input.read();
            if (next == -1) return line.size() == 0 ? null : line.toString("ISO-8859-1");
            if (sawCarriageReturn) {
                if (next == '\n') return line.toString("ISO-8859-1");
                line.write('\r');
                sawCarriageReturn = false;
            }
            if (next == '\r') sawCarriageReturn = true;
            else if (next == '\n') return line.toString("ISO-8859-1");
            else line.write(next);
        }
        throw new IOException("En-tête HTTP trop long.");
    }

    private static String firstHeader(Map<String, List<String>> headers, String name) {
        List<String> values = headers.get(name.toLowerCase(Locale.ROOT));
        return values == null || values.isEmpty() ? null : values.get(0);
    }

    private static boolean hasPositiveContentLength(Map<String, List<String>> headers) {
        String value = firstHeader(headers, "content-length");
        if (value == null) return false;
        try { return Long.parseLong(value) > 0; } catch (NumberFormatException ignored) { return true; }
    }

    private static boolean containsControlCharacters(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if ((c < 0x20 && c != '\t') || c == 0x7f) return true;
        }
        return false;
    }

    private static int responseCount(Response response) {
        int result = 1;
        while ((response = response.priorResponse()) != null) result++;
        return result;
    }

    private static void sendError(Socket socket, int code, String message) {
        try { sendError(socket.getOutputStream(), code, message); } catch (IOException ignored) {}
    }

    private static void sendError(OutputStream output, int code, String message) throws IOException {
        byte[] body = message.getBytes(StandardCharsets.UTF_8);
        String reason = code == 400 ? "Bad Request"
            : code == 403 ? "Forbidden"
            : code == 405 ? "Method Not Allowed"
            : code == 407 ? "Proxy Authentication Required"
            : code == 431 ? "Request Header Fields Too Large"
            : code == 503 ? "Service Unavailable"
            : "Bad Gateway";
        String head = "HTTP/1.1 " + code + " " + reason + "\r\n"
            + "Content-Type: text/plain; charset=utf-8\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Connection: close\r\n\r\n";
        output.write(head.getBytes(StandardCharsets.ISO_8859_1));
        output.write(body);
        output.flush();
    }

    private static InetAddress loopbackAddress() {
        try { return InetAddress.getByAddress(new byte[] { 127, 0, 0, 1 }); }
        catch (IOException impossible) { throw new IllegalStateException(impossible); }
    }

    private static void closeQuietly(Socket socket) {
        if (socket == null) return;
        try { socket.close(); } catch (IOException ignored) {}
    }

    private static final class HostPort {
        final String host;
        final int port;
        HostPort(String host, int port) {
            this.host = host;
            this.port = port;
        }
    }
}
