package __PACKAGE_NAME__;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.ImageButton;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.okhttp.OkHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import ee.forgr.capacitor_inappbrowser.WarisatStreamProxy;

import java.io.IOException;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

/**
 * Native Media3 player used for direct, user-selected media URLs.
 *
 * This is deliberately a companion to the managed WebView, not a replacement
 * for site players. DRM-protected or site-session-dependent playback stays in
 * the source page.
 */
public final class WarisatMediaPlayer {
    private final Activity activity;
    private final Bridge bridge;

    private FrameLayout overlay;
    private PlayerView playerView;
    private ImageButton closeButton;
    private ExoPlayer player;
    private DefaultTrackSelector trackSelector;
    private String preferredAspectRatio = "auto";
    private int maximumVideoWidth = 1920;
    private int maximumVideoHeight = 1080;
    private int lastAppliedPlayerWidth = -1;
    private int lastAppliedPlayerHeight = -1;
    private String activeUrl = "";
    private String activeTitle = "WariSat";
    private volatile String activeReferer = "";
    private volatile boolean allowHttpForActivePlayback = false;
    private boolean playerAllowsHttp = false;
    private boolean visible = false;
    private final WarisatStreamProxy streamProxy;

    public WarisatMediaPlayer(Activity activity, Bridge bridge) {
        this.activity = activity;
        this.bridge = bridge;
        this.streamProxy = WarisatStreamProxy.getInstance(activity.getApplicationContext());
    }

    public void play(String rawUrl, String title, boolean allowHttp, String referer) {
        activity.runOnUiThread(() -> startPlayback(rawUrl, title, allowHttp, referer));
    }

    public void setDisplaySettings(String aspectRatio, int maxWidth, int maxHeight) {
        activity.runOnUiThread(() -> {
            preferredAspectRatio = normalizeAspectRatio(aspectRatio);
            if (maxWidth >= 320 && maxWidth <= 7680) maximumVideoWidth = maxWidth;
            if (maxHeight >= 240 && maxHeight <= 4320) maximumVideoHeight = maxHeight;
            if (trackSelector != null) {
                trackSelector.setParameters(trackSelector.buildUponParameters()
                    .setMaxVideoSize(maximumVideoWidth, maximumVideoHeight)
                    .build());
            }
            applyPlayerLayout();
        });
    }

    private String normalizeAspectRatio(String value) {
        if (value == null) return "auto";
        String normalized = value.trim().toLowerCase(Locale.ROOT);
        switch (normalized) {
            case "auto":
            case "screen":
            case "16:9":
            case "16:10":
            case "21:9":
            case "4:3":
            case "19:9":
            case "19:10":
                return normalized;
            default:
                return "auto";
        }
    }

    private float getPreferredAspectRatio(int availableWidth, int availableHeight) {
        switch (preferredAspectRatio) {
            case "16:9": return 16f / 9f;
            case "16:10": return 16f / 10f;
            case "21:9": return 21f / 9f;
            case "4:3": return 4f / 3f;
            case "19:9": return 19f / 9f;
            case "19:10": return 19f / 10f;
            case "screen":
            default:
                return availableHeight > 0 ? (float) availableWidth / (float) availableHeight : 16f / 9f;
        }
    }

    private void applyPlayerLayout() {
        if (overlay == null || playerView == null) return;
        int availableWidth = overlay.getWidth();
        int availableHeight = overlay.getHeight();
        if (availableWidth <= 0 || availableHeight <= 0) return;

        FrameLayout.LayoutParams params;
        if ("auto".equals(preferredAspectRatio)) {
            playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
            params = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
                Gravity.CENTER
            );
        } else {
            float targetRatio = getPreferredAspectRatio(availableWidth, availableHeight);
            int targetWidth;
            int targetHeight;
            if (((float) availableWidth / availableHeight) > targetRatio) {
                targetHeight = availableHeight;
                targetWidth = Math.max(1, Math.round(targetHeight * targetRatio));
            } else {
                targetWidth = availableWidth;
                targetHeight = Math.max(1, Math.round(targetWidth / targetRatio));
            }
            playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_ZOOM);
            params = new FrameLayout.LayoutParams(targetWidth, targetHeight, Gravity.CENTER);
        }

        if (params.width != lastAppliedPlayerWidth || params.height != lastAppliedPlayerHeight) {
            lastAppliedPlayerWidth = params.width;
            lastAppliedPlayerHeight = params.height;
            playerView.setLayoutParams(params);
        }
    }

    private void startPlayback(String rawUrl, String title, boolean allowHttp, String referer) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            emit("error", "error", "L’adresse du flux est vide.");
            return;
        }

        final Uri uri;
        try {
            uri = Uri.parse(rawUrl.trim());
        } catch (Exception error) {
            emit("error", "error", "L’adresse du flux est invalide.");
            return;
        }

        final String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            emit("error", "error", "Le lecteur WariSat accepte uniquement les URL HTTP ou HTTPS.");
            return;
        }
        if ("http".equals(scheme) && !allowHttp) {
            emit("error", "error", "Ce flux utilise HTTP non chiffré. Active l’autorisation HTTP dans le lecteur pour continuer.");
            return;
        }

        activeUrl = uri.toString();
        activeTitle = title == null || title.trim().isEmpty() ? "WariSat" : title.trim();
        activeReferer = isHttpUrl(referer) ? referer.trim() : "";
        allowHttpForActivePlayback = allowHttp;

        try {
            ensurePlayerView();
            if (player != null && playerAllowsHttp != allowHttp) {
                playerView.setPlayer(null);
                player.release();
                player = null;
            }
            playerAllowsHttp = allowHttp;
            ensurePlayer();
            playerView.setPlayer(player);
            lastAppliedPlayerWidth = -1;
            lastAppliedPlayerHeight = -1;
            applyPlayerLayout();
            overlay.setKeepScreenOn(true);
            overlay.setVisibility(View.VISIBLE);
            overlay.bringToFront();
            visible = true;

            if (activity instanceof MainActivity) {
                ((MainActivity) activity).setWarisatImmersiveMode(true);
            }

            MediaMetadata metadata = new MediaMetadata.Builder()
                .setTitle(activeTitle)
                .build();

            MediaItem.Builder mediaItem = new MediaItem.Builder()
                .setUri(uri)
                .setMediaMetadata(metadata);

            String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
            if (path.endsWith(".m3u8")) {
                mediaItem.setMimeType("application/x-mpegURL");
            } else if (path.endsWith(".mpd")) {
                mediaItem.setMimeType("application/dash+xml");
            } else if (path.endsWith(".mp4")) {
                mediaItem.setMimeType("video/mp4");
            }

            emit("state", "preparing", "Préparation du flux…");
            player.setMediaItem(mediaItem.build());
            player.prepare();
            player.play();
            playerView.requestFocus();
        } catch (Exception error) {
            emit("error", "error", error.getMessage() == null
                ? "Impossible d’initialiser le lecteur multimédia."
                : error.getMessage());
        }
    }

    private void ensurePlayer() throws IOException {
        if (player != null) return;

        // The proxy is scoped to direct Media3 playback. Browser WebViews keep
        // their native Android networking path and are not globally redirected.
        streamProxy.start();

        final String userAgent;
        String detectedUserAgent;
        try {
            detectedUserAgent = WebSettings.getDefaultUserAgent(activity);
        } catch (Exception ignored) {
            detectedUserAgent = "WariSat Android Media3";
        }
        final String requestUserAgent = detectedUserAgent;

        OkHttpClient networkClient = new OkHttpClient.Builder()
            .proxy(streamProxy.createProxy())
            .proxyAuthenticator(streamProxy.createProxyAuthenticator())
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(allowHttpForActivePlayback)
            .addNetworkInterceptor(chain -> {
                Request original = chain.request();
                String scheme = original.url().scheme();
                if ("http".equalsIgnoreCase(scheme) && !allowHttpForActivePlayback) {
                    throw new IOException("Un segment du flux tente d’utiliser HTTP non chiffré. Active l’autorisation HTTP pour continuer.");
                }

                Request.Builder request = original.newBuilder()
                    .header("User-Agent", requestUserAgent);
                try {
                    // Read cookies for the actual request URL (including each CDN
                    // redirect target) so a server cookie is never copied to another host.
                    String cookies = CookieManager.getInstance().getCookie(original.url().toString());
                    if (cookies != null && !cookies.isEmpty()) request.header("Cookie", cookies);
                    else request.removeHeader("Cookie");
                } catch (Exception ignored) {
                    request.removeHeader("Cookie");
                }

                String referer = activeReferer;
                if (isHttpUrl(referer)) {
                    request.header("Referer", referer);
                    Uri sourceUri = Uri.parse(referer);
                    if (sourceUri.getScheme() != null && sourceUri.getAuthority() != null) {
                        request.header("Origin", sourceUri.getScheme() + "://" + sourceUri.getAuthority());
                    }
                }

                Response response = chain.proceed(request.build());
                try {
                    List<String> setCookies = response.headers("Set-Cookie");
                    String responseUrl = response.request().url().toString();
                    for (String setCookie : setCookies) {
                        CookieManager.getInstance().setCookie(responseUrl, setCookie);
                    }
                    if (!setCookies.isEmpty()) CookieManager.getInstance().flush();
                } catch (Exception ignored) {
                    // The player can still play public streams when WebView cookie storage is unavailable.
                }
                return response;
            })
            .build();

        OkHttpDataSource.Factory dataSourceFactory = new OkHttpDataSource.Factory(networkClient);
        DefaultMediaSourceFactory mediaSourceFactory = new DefaultMediaSourceFactory(dataSourceFactory);
        trackSelector = new DefaultTrackSelector(activity);
        trackSelector.setParameters(trackSelector.buildUponParameters()
            .setMaxVideoSize(maximumVideoWidth, maximumVideoHeight)
            .build());
        ExoPlayer.Builder playerBuilder = new ExoPlayer.Builder(activity)
            .setTrackSelector(trackSelector)
            .setMediaSourceFactory(mediaSourceFactory);

        boolean lowMemoryTv = activity instanceof MainActivity
            && ((MainActivity) activity).isWarisatLowMemoryTV();
        if (lowMemoryTv) {
            DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(8000, 30000, 800, 1500)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build();
            playerBuilder.setLoadControl(loadControl);
        }
        player = playerBuilder.build();
        AudioAttributes audioAttributes = new AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build();
        player.setAudioAttributes(audioAttributes, true);
        player.setHandleAudioBecomingNoisy(true);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int playbackState) {
                String state;
                switch (playbackState) {
                    case Player.STATE_BUFFERING:
                        state = "buffering";
                        break;
                    case Player.STATE_READY:
                        state = "ready";
                        break;
                    case Player.STATE_ENDED:
                        state = "ended";
                        break;
                    case Player.STATE_IDLE:
                    default:
                        state = "idle";
                        break;
                }
                emit("state", state, null);
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                emit("state", isPlaying ? "playing" : "paused", null);
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                String message = error.getMessage();
                if (message == null || message.trim().isEmpty()) {
                    message = "Le flux n’a pas pu être lu (code " + error.getErrorCodeName() + ").";
                } else {
                    message = "Échec de lecture (" + error.getErrorCodeName() + ") : " + message;
                }
                emit("error", "error", message);
                if (overlay != null) {
                    overlay.setKeepScreenOn(false);
                    overlay.setVisibility(View.GONE);
                }
                visible = false;
            }
        });
    }

    private void ensurePlayerView() {
        if (overlay != null) return;

        View rootView = activity.findViewById(android.R.id.content);
        if (!(rootView instanceof ViewGroup)) {
            throw new IllegalStateException("Conteneur natif de l’application introuvable.");
        }

        overlay = new FrameLayout(activity);
        overlay.setBackgroundColor(Color.BLACK);
        overlay.setKeepScreenOn(false);
        overlay.setVisibility(View.GONE);
        overlay.setFocusable(true);
        overlay.setFocusableInTouchMode(true);

        playerView = new PlayerView(activity);
        playerView.setUseController(true);
        playerView.setControllerAutoShow(true);
        playerView.setControllerHideOnTouch(true);
        playerView.setControllerShowTimeoutMs(6000);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        playerView.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_ZOOM);
        playerView.setKeepContentOnPlayerReset(true);
        playerView.setKeepScreenOn(true);

        FrameLayout.LayoutParams playerParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        );
        overlay.addView(playerView, playerParams);
        overlay.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if ((right - left) != (oldRight - oldLeft) || (bottom - top) != (oldBottom - oldTop)) {
                lastAppliedPlayerWidth = -1;
                lastAppliedPlayerHeight = -1;
                applyPlayerLayout();
            }
        });
        overlay.post(this::applyPlayerLayout);

        closeButton = new ImageButton(activity);
        closeButton.setImageResource(android.R.drawable.ic_menu_close_clear_cancel);
        closeButton.setColorFilter(Color.WHITE);
        closeButton.setBackground(new ColorDrawable(Color.argb(185, 25, 25, 30)));
        closeButton.setContentDescription("Fermer le lecteur WariSat");
        closeButton.setFocusable(true);
        closeButton.setFocusableInTouchMode(true);
        closeButton.setOnClickListener(view -> close());

        FrameLayout.LayoutParams closeParams = new FrameLayout.LayoutParams(dp(52), dp(52), Gravity.TOP | Gravity.END);
        closeParams.setMargins(0, dp(12), dp(12), 0);
        playerView.getOverlayFrameLayout().addView(closeButton, closeParams);

        ((ViewGroup) rootView).addView(overlay, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        overlay.bringToFront();
    }

    private boolean isHttpUrl(String value) {
        if (value == null || value.trim().isEmpty()) return false;
        Uri uri = Uri.parse(value.trim());
        return "https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme());
    }

    public void pause() {
        activity.runOnUiThread(() -> {
            if (player != null) player.pause();
        });
    }

    public void resume() {
        activity.runOnUiThread(() -> {
            if (player != null && visible) player.play();
        });
    }

    public void seekTo(long positionMs) {
        activity.runOnUiThread(() -> {
            if (player != null && visible) player.seekTo(Math.max(0L, positionMs));
        });
    }

    public void setVolume(float volume) {
        activity.runOnUiThread(() -> {
            if (player != null) player.setVolume(Math.max(0f, Math.min(1f, volume)));
        });
    }

    public boolean isVisible() {
        return visible;
    }

    public boolean dispatchKeyEvent(KeyEvent event) {
        if (!visible || event == null) return false;
        if (event.getAction() == KeyEvent.ACTION_DOWN
            && (event.getKeyCode() == KeyEvent.KEYCODE_BACK
                || event.getKeyCode() == KeyEvent.KEYCODE_ESCAPE)) {
            if (playerView != null && playerView.isControllerFullyVisible()) {
                playerView.hideController();
            } else {
                close();
            }
            return true;
        }
        if (event.getAction() == KeyEvent.ACTION_DOWN && player != null) {
            switch (event.getKeyCode()) {
                case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                    if (player.isPlaying()) player.pause(); else player.play();
                    return true;
                case KeyEvent.KEYCODE_MEDIA_PLAY:
                    player.play();
                    return true;
                case KeyEvent.KEYCODE_MEDIA_PAUSE:
                case KeyEvent.KEYCODE_MEDIA_STOP:
                    player.pause();
                    if (event.getKeyCode() == KeyEvent.KEYCODE_MEDIA_STOP) player.seekTo(0);
                    return true;
                default:
                    break;
            }
        }
        if (event.getAction() == KeyEvent.ACTION_DOWN
            && event.getKeyCode() == KeyEvent.KEYCODE_DPAD_UP
            && closeButton != null
            && !closeButton.hasFocus()) {
            closeButton.requestFocus();
            return true;
        }
        return overlay != null && overlay.dispatchKeyEvent(event);
    }

    public void close() {
        activity.runOnUiThread(this::closeOnUiThread);
    }

    private void closeOnUiThread() {
        if (player != null) {
            player.stop();
        }
        if (overlay != null) {
            overlay.setKeepScreenOn(false);
            overlay.setVisibility(View.GONE);
        }
        visible = false;
        if (activity instanceof MainActivity) {
            MainActivity mainActivity = (MainActivity) activity;
            mainActivity.setWarisatImmersiveMode(false);
            if (mainActivity.isWarisatLowMemoryTV()) releasePlayerInstance();
        }
        emit("closed", "closed", null);
    }

    private void releasePlayerInstance() {
        if (playerView != null) playerView.setPlayer(null);
        if (player != null) {
            player.release();
            player = null;
        }
        trackSelector = null;
    }

    public void trimMemory() {
        activity.runOnUiThread(() -> {
            if (!visible) releasePlayerInstance();
        });
    }

    public void release() {
        activity.runOnUiThread(() -> {
            visible = false;
            releasePlayerInstance();
            WarisatStreamProxy.releaseShared();
            if (overlay != null) {
                ViewGroup parent = (ViewGroup) overlay.getParent();
                if (parent != null) parent.removeView(overlay);
            }
            overlay = null;
            playerView = null;
            closeButton = null;
        });
    }

    private int dp(float value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    private void emit(String type, String state, String message) {
        if (bridge == null) return;
        JSObject detail = new JSObject();
        detail.put("type", type);
        detail.put("state", state);
        detail.put("url", activeUrl);
        detail.put("title", activeTitle);
        if (message != null) detail.put("message", message);
        activity.runOnUiThread(() ->
            bridge.triggerJSEvent("warisatNativeMediaEvent", "window", detail.toString())
        );
    }
}
