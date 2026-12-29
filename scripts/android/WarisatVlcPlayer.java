package __PACKAGE_NAME__;

import android.app.Activity;
import android.app.ActivityManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import android.webkit.WebSettings;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import ee.forgr.capacitor_inappbrowser.WarisatStreamProxy;

import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Locale;

/**
 * LibVLC player for direct HTTP(S) media URLs on the dedicated Android TV build.
 * Website-owned players remain inside their original WebViews.
 */
public final class WarisatVlcPlayer {
    private static final String SOCKS_USER = "warisat";
    private static final int SEEK_STEP_MS = 10000;
    private static final long CONTROLS_HIDE_DELAY_MS = 7000L;

    private final Activity activity;
    private final Bridge bridge;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final WarisatStreamProxy streamProxy;

    private FrameLayout overlay;
    private VLCVideoLayout videoLayout;
    private LinearLayout topBar;
    private LinearLayout bottomBar;
    private TextView titleView;
    private TextView stateView;
    private TextView timeView;
    private TextView playPauseButton;
    private TextView closeButton;
    private SeekBar seekBar;

    private LibVLC libVlc;
    private MediaPlayer player;
    private String preferredAspectRatio = "auto";
    private int maximumVideoWidth = 1920;
    private int maximumVideoHeight = 1080;
    private String activeUrl = "";
    private String activeTitle = "WariSat";
    private volatile String activeReferer = "";
    private boolean allowHttpForActivePlayback = false;
    private boolean visible = false;
    private boolean controlsVisible = true;
    private boolean userSeeking = false;
    private long lastKnownLength = 0L;
    private int smartBufferingEpisodes = 0;
    private long smartBufferingWindowStartedAt = 0L;
    private boolean bufferingEpisodeActive = false;
    private SmartPlaybackProfile activeSmartProfile;

    private static final long SMART_BUFFERING_WINDOW_MS = 120000L;

    private final Runnable hideControlsRunnable = () -> setControlsVisible(false);
    private final Runnable progressRunnable = new Runnable() {
        @Override
        public void run() {
            updateProgress();
            if (visible) mainHandler.postDelayed(this, 1000L);
        }
    };

    public WarisatVlcPlayer(Activity activity, Bridge bridge) {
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
            applyAspectRatio();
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

        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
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
        bufferingEpisodeActive = false;
        activeSmartProfile = resolveSmartPlaybackProfile();

        try {
            ensurePlayerView();
            streamProxy.setSocksHttpAllowed(allowHttp);
            streamProxy.start();
            ensurePlayer();
            player.stop();
            player.setAspectRatio(null);
            applyAspectRatio();

            Media media = new Media(libVlc, uri);
            media.setHWDecoderEnabled(true, false);
            media.addOption(":network-caching=" + activeSmartProfile.networkCachingMs);
            media.addOption(":live-caching=" + activeSmartProfile.networkCachingMs);
            media.addOption(":http-reconnect");
            media.addOption(":no-video-title-show");

            String userAgent;
            try {
                userAgent = WebSettings.getDefaultUserAgent(activity);
            } catch (Exception ignored) {
                userAgent = "WariSat/TV";
            }
            media.addOption(":http-user-agent=" + cleanOption(userAgent));
            if (isHttpUrl(activeReferer)) {
                media.addOption(":http-referrer=" + cleanOption(activeReferer));
            }
            int preferredResolution = Math.min(
                activeSmartProfile.preferredResolution,
                Math.min(maximumVideoWidth, maximumVideoHeight) <= 720 ? 720 :
                    (maximumVideoWidth <= 1280 ? 720 : activeSmartProfile.preferredResolution)
            );
            media.addOption(":preferred-resolution=" + preferredResolution);

            player.setMedia(media);
            media.release();

            overlay.setKeepScreenOn(true);
            overlay.setVisibility(View.VISIBLE);
            overlay.bringToFront();
            visible = true;
            setControlsVisible(true);
            updatePlayPauseLabel(false);
            if (activity instanceof MainActivity) {
                ((MainActivity) activity).setWarisatImmersiveMode(true);
            }
            emitSmartProfile("playback-start");
            emit("state", "preparing", "Préparation du flux avec LibVLC…");
            player.play();
            mainHandler.removeCallbacks(progressRunnable);
            mainHandler.post(progressRunnable);
            videoLayout.requestFocus();
        } catch (Exception error) {
            emit("error", "error", error.getMessage() == null
                ? "Impossible d’initialiser LibVLC."
                : error.getMessage());
        }
    }

    private void ensurePlayer() throws IOException {
        if (libVlc != null && player != null) return;

        ArrayList<String> options = new ArrayList<>();
        options.add("--no-video-title-show");
        options.add("--avcodec-hw=any");
        options.add("--drop-late-frames");
        options.add("--skip-frames");
        SmartPlaybackProfile profile = activeSmartProfile != null
            ? activeSmartProfile : resolveSmartPlaybackProfile();
        options.add("--network-caching=" + profile.networkCachingMs);
        options.add("--live-caching=" + profile.networkCachingMs);
        options.add("--socks=127.0.0.1:" + streamProxy.getPort());
        options.add("--socks-user=" + SOCKS_USER);
        options.add("--socks-pwd=" + streamProxy.getSocksPassword());

        libVlc = new LibVLC(activity.getApplicationContext(), options);
        player = new MediaPlayer(libVlc);
        player.setEventListener(event -> handlePlayerEvent(event));
        player.attachViews(videoLayout, null, false, false);
    }

    private boolean isAndroidTV() {
        return activity instanceof MainActivity && ((MainActivity) activity).isWarisatAndroidTV();
    }

    private boolean isLowMemoryTV() {
        return activity instanceof MainActivity && ((MainActivity) activity).isWarisatLowMemoryTV();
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

        videoLayout = new VLCVideoLayout(activity);
        videoLayout.setKeepScreenOn(true);
        videoLayout.setFocusable(true);
        videoLayout.setOnClickListener(view -> {
            if (controlsVisible) setControlsVisible(false);
            else showControls();
        });
        videoLayout.setOnHoverListener((view, event) -> {
            if (event.getAction() == MotionEvent.ACTION_HOVER_ENTER
                || event.getAction() == MotionEvent.ACTION_HOVER_MOVE) {
                showControls();
            }
            return false;
        });
        overlay.addView(videoLayout, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        topBar = new LinearLayout(activity);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setPadding(dp(18), dp(8), dp(12), dp(8));
        topBar.setBackground(new ColorDrawable(Color.argb(165, 8, 8, 8)));

        titleView = new TextView(activity);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(16);
        titleView.setSingleLine(true);
        titleView.setText("WariSat");
        topBar.addView(titleView, new LinearLayout.LayoutParams(0, dp(48), 1f));

        closeButton = makeAction("✕");
        closeButton.setContentDescription("Fermer le lecteur WariSat");
        closeButton.setOnClickListener(view -> close());
        topBar.addView(closeButton, new LinearLayout.LayoutParams(dp(56), dp(48)));

        FrameLayout.LayoutParams topParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(64), Gravity.TOP
        );
        overlay.addView(topBar, topParams);

        bottomBar = new LinearLayout(activity);
        bottomBar.setGravity(Gravity.CENTER_VERTICAL);
        bottomBar.setOrientation(LinearLayout.HORIZONTAL);
        bottomBar.setPadding(dp(12), dp(6), dp(12), dp(6));
        bottomBar.setBackground(new ColorDrawable(Color.argb(175, 8, 8, 8)));

        TextView rewind = makeAction("−10 s");
        rewind.setOnClickListener(view -> seekBy(-SEEK_STEP_MS));
        bottomBar.addView(rewind, new LinearLayout.LayoutParams(dp(66), dp(48)));

        playPauseButton = makeAction("Ⅱ");
        playPauseButton.setContentDescription("Pause ou reprise");
        playPauseButton.setOnClickListener(view -> togglePlayback());
        bottomBar.addView(playPauseButton, new LinearLayout.LayoutParams(dp(60), dp(48)));

        TextView forward = makeAction("+10 s");
        forward.setOnClickListener(view -> seekBy(SEEK_STEP_MS));
        bottomBar.addView(forward, new LinearLayout.LayoutParams(dp(66), dp(48)));

        seekBar = new SeekBar(activity);
        seekBar.setMax(1000);
        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (fromUser && timeView != null && lastKnownLength > 0) {
                    long preview = (lastKnownLength * progress) / 1000L;
                    timeView.setText(formatTime(preview) + " / " + formatTime(lastKnownLength));
                }
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {
                userSeeking = true;
                showControls();
            }

            @Override
            public void onStopTrackingTouch(SeekBar bar) {
                userSeeking = false;
                if (player != null && lastKnownLength > 0) {
                    player.setTime((lastKnownLength * bar.getProgress()) / 1000L);
                }
            }
        });
        bottomBar.addView(seekBar, new LinearLayout.LayoutParams(0, dp(48), 1f));

        timeView = new TextView(activity);
        timeView.setTextColor(Color.WHITE);
        timeView.setTextSize(12);
        timeView.setGravity(Gravity.CENTER);
        timeView.setText("00:00 / 00:00");
        bottomBar.addView(timeView, new LinearLayout.LayoutParams(dp(112), dp(48)));

        FrameLayout.LayoutParams bottomParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(64), Gravity.BOTTOM
        );
        overlay.addView(bottomBar, bottomParams);

        stateView = new TextView(activity);
        stateView.setTextColor(Color.WHITE);
        stateView.setTextSize(13);
        stateView.setPadding(dp(12), dp(8), dp(12), dp(8));
        stateView.setBackground(new ColorDrawable(Color.argb(145, 8, 8, 8)));
        FrameLayout.LayoutParams stateParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );
        overlay.addView(stateView, stateParams);
        stateView.setVisibility(View.GONE);

        ((ViewGroup) rootView).addView(overlay, new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        overlay.bringToFront();
    }

    private TextView makeAction(String label) {
        TextView button = new TextView(activity);
        button.setText(label);
        button.setTextColor(Color.WHITE);
        button.setTextSize(15);
        button.setGravity(Gravity.CENTER);
        button.setFocusable(true);
        button.setFocusableInTouchMode(true);
        button.setBackground(new ColorDrawable(Color.argb(150, 35, 35, 40)));
        return button;
    }

    private void handlePlayerEvent(MediaPlayer.Event event) {
        if (event == null) return;
        switch (event.type) {
            case MediaPlayer.Event.Opening:
                showState("Ouverture du flux…");
                emit("state", "preparing", "Ouverture du flux…");
                break;
            case MediaPlayer.Event.Buffering:
                if (!bufferingEpisodeActive) {
                    bufferingEpisodeActive = true;
                    recordBufferingEpisode();
                }
                showState("Mise en mémoire tampon…");
                emit("state", "buffering", "Mise en mémoire tampon…");
                break;
            case MediaPlayer.Event.Playing:
                bufferingEpisodeActive = false;
                hideState();
                updatePlayPauseLabel(true);
                emit("state", "playing", null);
                break;
            case MediaPlayer.Event.Paused:
                updatePlayPauseLabel(false);
                emit("state", "paused", null);
                break;
            case MediaPlayer.Event.Stopped:
                updatePlayPauseLabel(false);
                emit("state", "stopped", null);
                break;
            case MediaPlayer.Event.EndReached:
                updatePlayPauseLabel(false);
                emit("state", "ended", null);
                break;
            case MediaPlayer.Event.EncounteredError:
                hideState();
                emit("error", "error", "LibVLC n’a pas réussi à décoder ou à ouvrir ce flux.");
                break;
            default:
                break;
        }
    }

    private SmartPlaybackProfile resolveSmartPlaybackProfile() {
        boolean lowMemoryTv = isLowMemoryTV();
        long availableRamMb = 0L;
        boolean systemLowMemory = false;
        if (lowMemoryTv) {
            try {
                ActivityManager manager = (ActivityManager) activity.getSystemService(Activity.ACTIVITY_SERVICE);
                if (manager != null) {
                    ActivityManager.MemoryInfo memoryInfo = new ActivityManager.MemoryInfo();
                    manager.getMemoryInfo(memoryInfo);
                    availableRamMb = memoryInfo.availMem / (1024L * 1024L);
                    systemLowMemory = memoryInfo.lowMemory;
                }
            } catch (Exception ignored) {
                // Keep the conservative device-level profile if live memory data is unavailable.
            }
        }

        boolean criticalMemory = lowMemoryTv && (
            systemLowMemory || (availableRamMb > 0L && availableRamMb <= 96L)
        );
        int networkCachingMs = criticalMemory ? 1800 : (lowMemoryTv ? 2500 : 1500);
        int preferredResolution = criticalMemory ? 576 : (lowMemoryTv ? 720 : 1080);
        String memoryPressure = criticalMemory ? "critical" : (lowMemoryTv ? "constrained" : "normal");

        // A repeated buffering pattern informs the next stream session. We do not
        // interrupt the current movie or pretend to increase the Internet bandwidth.
        if (isAndroidTV() && smartBufferingEpisodes >= 2 && !criticalMemory) {
            networkCachingMs = Math.min(lowMemoryTv ? 4500 : 4000, networkCachingMs + 750);
            preferredResolution = lowMemoryTv ? 576 : 720;
        }

        return new SmartPlaybackProfile(
            networkCachingMs, preferredResolution, memoryPressure, availableRamMb,
            smartBufferingEpisodes
        );
    }

    private void recordBufferingEpisode() {
        if (!isAndroidTV()) return;
        long now = System.currentTimeMillis();
        if (smartBufferingWindowStartedAt == 0L || now - smartBufferingWindowStartedAt > SMART_BUFFERING_WINDOW_MS) {
            smartBufferingWindowStartedAt = now;
            smartBufferingEpisodes = 0;
        }
        smartBufferingEpisodes++;
        activeSmartProfile = resolveSmartPlaybackProfile();
        if (smartBufferingEpisodes == 2) emitSmartProfile("repeated-buffering-next-session");
    }

    private void emitSmartProfile(String reason) {
        if (!isAndroidTV() || bridge == null || activeSmartProfile == null) return;
        JSObject detail = new JSObject();
        detail.put("type", "smart");
        detail.put("state", "adaptive-profile");
        detail.put("reason", reason);
        detail.put("url", activeUrl);
        detail.put("title", activeTitle);
        detail.put("memoryPressure", activeSmartProfile.memoryPressure);
        detail.put("availableRamMb", activeSmartProfile.availableRamMb);
        detail.put("networkCachingMs", activeSmartProfile.networkCachingMs);
        detail.put("preferredResolution", activeSmartProfile.preferredResolution);
        detail.put("bufferingEpisodes", activeSmartProfile.bufferingEpisodes);
        detail.put("appliesTo", "next-playback");
        activity.runOnUiThread(() ->
            bridge.triggerJSEvent("warisatNativeMediaEvent", "window", detail.toString())
        );
    }

    private static final class SmartPlaybackProfile {
        final int networkCachingMs;
        final int preferredResolution;
        final String memoryPressure;
        final long availableRamMb;
        final int bufferingEpisodes;

        SmartPlaybackProfile(int networkCachingMs, int preferredResolution,
            String memoryPressure, long availableRamMb, int bufferingEpisodes) {
            this.networkCachingMs = networkCachingMs;
            this.preferredResolution = preferredResolution;
            this.memoryPressure = memoryPressure;
            this.availableRamMb = availableRamMb;
            this.bufferingEpisodes = bufferingEpisodes;
        }
    }

    private void showState(String message) {
        mainHandler.post(() -> {
            if (stateView == null || !visible) return;
            stateView.setText(message);
            stateView.setVisibility(View.VISIBLE);
        });
    }

    private void hideState() {
        mainHandler.post(() -> {
            if (stateView != null) stateView.setVisibility(View.GONE);
        });
    }

    private void updatePlayPauseLabel(boolean playing) {
        mainHandler.post(() -> {
            if (playPauseButton != null) {
                playPauseButton.setText(playing ? "Ⅱ" : "▶");
                playPauseButton.setContentDescription(playing ? "Mettre en pause" : "Reprendre");
            }
        });
    }

    private void updateProgress() {
        if (player == null || !visible) return;
        try {
            long position = Math.max(0L, player.getTime());
            long length = Math.max(0L, player.getLength());
            if (length > 0) lastKnownLength = length;
            if (!userSeeking && seekBar != null && length > 0) {
                seekBar.setProgress((int) Math.min(1000L, (position * 1000L) / length));
            }
            if (timeView != null) {
                timeView.setText(formatTime(position) + " / " + formatTime(length));
            }
        } catch (Exception ignored) {
            // Some live streams do not expose a duration or seek position.
        }
    }

    private String formatTime(long millis) {
        long totalSeconds = Math.max(0L, millis) / 1000L;
        long hours = totalSeconds / 3600L;
        long minutes = (totalSeconds % 3600L) / 60L;
        long seconds = totalSeconds % 60L;
        return hours > 0
            ? String.format(Locale.ROOT, "%d:%02d:%02d", hours, minutes, seconds)
            : String.format(Locale.ROOT, "%02d:%02d", minutes, seconds);
    }

    private void showControls() {
        setControlsVisible(true);
    }

    private void setControlsVisible(boolean show) {
        controlsVisible = show;
        if (topBar != null) topBar.setVisibility(show ? View.VISIBLE : View.GONE);
        if (bottomBar != null) bottomBar.setVisibility(show ? View.VISIBLE : View.GONE);
        mainHandler.removeCallbacks(hideControlsRunnable);
        if (show && visible) mainHandler.postDelayed(hideControlsRunnable, CONTROLS_HIDE_DELAY_MS);
    }

    private void applyAspectRatio() {
        if (player == null) return;
        String ratio = "auto".equals(preferredAspectRatio) || "screen".equals(preferredAspectRatio)
            ? null : preferredAspectRatio;
        player.setAspectRatio(ratio);
    }

    private String cleanOption(String value) {
        if (value == null) return "";
        return value.replace("\r", "").replace("\n", "").trim();
    }

    private boolean isHttpUrl(String value) {
        if (value == null || value.trim().isEmpty()) return false;
        Uri uri = Uri.parse(value.trim());
        return "https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme());
    }

    private void togglePlayback() {
        if (player == null) return;
        if (player.isPlaying()) {
            player.pause();
            updatePlayPauseLabel(false);
        } else {
            player.play();
            updatePlayPauseLabel(true);
        }
        showControls();
    }

    private void seekBy(long deltaMs) {
        if (player == null) return;
        long current = Math.max(0L, player.getTime());
        long length = Math.max(0L, player.getLength());
        long target = Math.max(0L, current + deltaMs);
        if (length > 0) target = Math.min(length, target);
        player.setTime(target);
        showControls();
    }

    public void pause() {
        activity.runOnUiThread(() -> {
            if (player != null) player.pause();
            updatePlayPauseLabel(false);
        });
    }

    public void resume() {
        activity.runOnUiThread(() -> {
            if (player != null && visible) player.play();
            updatePlayPauseLabel(true);
        });
    }

    public void seekTo(long positionMs) {
        activity.runOnUiThread(() -> {
            if (player != null && visible) player.setTime(Math.max(0L, positionMs));
        });
    }

    public void setVolume(float volume) {
        activity.runOnUiThread(() -> {
            if (player != null) player.setVolume(Math.max(0, Math.min(100, Math.round(volume * 100f))));
        });
    }

    public boolean isVisible() {
        return visible;
    }

    public boolean dispatchKeyEvent(KeyEvent event) {
        if (!visible || event == null || event.getAction() != KeyEvent.ACTION_DOWN) return false;
        int keyCode = event.getKeyCode();

        if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
            if (controlsVisible) setControlsVisible(false);
            else close();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE) {
            togglePlayback();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY) {
            resume();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE || keyCode == KeyEvent.KEYCODE_MEDIA_STOP) {
            pause();
            if (keyCode == KeyEvent.KEYCODE_MEDIA_STOP && player != null) player.setTime(0L);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
            seekBy(-SEEK_STEP_MS);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) {
            seekBy(SEEK_STEP_MS);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
            togglePlayback();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_UP && closeButton != null) {
            showControls();
            closeButton.requestFocus();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
            showControls();
            if (playPauseButton != null) playPauseButton.requestFocus();
            return true;
        }

        showControls();
        return overlay != null && overlay.dispatchKeyEvent(event);
    }

    public void close() {
        activity.runOnUiThread(this::closeOnUiThread);
    }

    private void closeOnUiThread() {
        mainHandler.removeCallbacks(progressRunnable);
        mainHandler.removeCallbacks(hideControlsRunnable);
        if (player != null) player.stop();
        if (overlay != null) {
            overlay.setKeepScreenOn(false);
            overlay.setVisibility(View.GONE);
        }
        visible = false;
        if (activity instanceof MainActivity) {
            MainActivity mainActivity = (MainActivity) activity;
            mainActivity.setWarisatImmersiveMode(false);
            if (mainActivity.isWarisatLowMemoryTV()) {
                releasePlayerInstance();
            }
        }
        emit("closed", "closed", null);
    }

    private void releasePlayerInstance() {
        if (player != null) {
            try { player.stop(); } catch (Exception ignored) {}
            try { player.detachViews(); } catch (Exception ignored) {}
            try { player.release(); } catch (Exception ignored) {}
            player = null;
        }
        if (libVlc != null) {
            try { libVlc.release(); } catch (Exception ignored) {}
            libVlc = null;
        }
    }

    public void trimMemory() {
        activity.runOnUiThread(() -> {
            if (!visible) {
                releasePlayerInstance();
            }
        });
    }

    public void release() {
        activity.runOnUiThread(() -> {
            visible = false;
            mainHandler.removeCallbacks(progressRunnable);
            mainHandler.removeCallbacks(hideControlsRunnable);
            releasePlayerInstance();
            WarisatStreamProxy.releaseShared();
            if (overlay != null) {
                ViewGroup parent = (ViewGroup) overlay.getParent();
                if (parent != null) parent.removeView(overlay);
            }
            overlay = null;
            videoLayout = null;
            topBar = null;
            bottomBar = null;
            titleView = null;
            stateView = null;
            timeView = null;
            seekBar = null;
            closeButton = null;
            playPauseButton = null;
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
