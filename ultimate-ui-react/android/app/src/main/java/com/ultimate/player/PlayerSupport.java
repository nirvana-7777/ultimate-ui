package com.ultimate.player;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.Format;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DecoderReuseEvaluation;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.HttpMediaDrmCallback;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Request parsing shared by the phone player (PlayerActivity) and the Android TV
 * player behind the WebView (NativePlayerPlugin). Request JSON:
 * {
 *   "url": "...mpd | ...m3u8 | ...ts", "title": "...", "subtitle": "...",
 *   "drm": { "servers": {"com.widevine.alpha": "https://license"},
 *            "headers": {"com.widevine.alpha": {"CID": "..."}} },   // optional
 *   "headers": {"Referer": "..."}                                    // optional, manifest + segments
 * }
 */
@OptIn(markerClass = UnstableApi.class)
final class PlayerSupport {

    private static final String WIDEVINE = "com.widevine.alpha";
    private static final String PLAYREADY = "com.microsoft.playready";

    interface ErrorSink {
        void onError(String message);
    }

    private PlayerSupport() {
    }

    /**
     * Player for live TV. Decoding is done by MediaCodec, i.e. the device's hardware
     * decoders (no software extension renderers are linked, so there is nothing else
     * to fall back to). Decoder fallback lets ExoPlayer try the next decoder when the
     * preferred one fails to initialise, instead of failing the channel. Smaller
     * buffers than the 50 s default: a live stream gains nothing from them, they only
     * cost memory on weak boxes, and a low start threshold makes zapping quicker.
     */
    static ExoPlayer.Builder playerBuilder(Context context) {
        DefaultRenderersFactory renderers = new DefaultRenderersFactory(context).setEnableDecoderFallback(true);
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(15_000, 30_000, 750, 3_000)
                .build();
        return new ExoPlayer.Builder(context, renderers).setLoadControl(loadControl);
    }

    /** Remembers which decoder runs, so "hardware or software?" can be answered on a real device. */
    static final class PlaybackProbe implements AnalyticsListener {
        volatile String decoder = "";
        volatile String codec = "";
        volatile int width;
        volatile int height;
        volatile long dropped;

        boolean isHardware() {
            String n = decoder.toLowerCase(Locale.ROOT);
            return !n.isEmpty() && !n.startsWith("omx.google.") && !n.startsWith("c2.android.")
                    && !n.startsWith("c2.google.") && !n.contains(".sw.");
        }

        @Override
        public void onVideoDecoderInitialized(@NonNull EventTime eventTime, @NonNull String decoderName,
                                              long initializedTimestampMs, long initializationDurationMs) {
            decoder = decoderName;
            dropped = 0;
            android.util.Log.i("UltimateTV", "video decoder " + decoderName + " hardware=" + isHardware());
        }

        @Override
        public void onVideoInputFormatChanged(@NonNull EventTime eventTime, @NonNull Format format,
                                              @Nullable DecoderReuseEvaluation reuse) {
            codec = format.sampleMimeType == null ? "" : format.sampleMimeType;
            width = format.width;
            height = format.height;
        }

        @Override
        public void onDroppedVideoFrames(@NonNull EventTime eventTime, int droppedFrames, long elapsedMs) {
            dropped += droppedFrames;
        }
    }

    static DefaultMediaSourceFactory mediaSourceFactory(JSONObject request) {
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(15000);
        JSONObject headers = request.optJSONObject("headers");
        if (headers != null) http.setDefaultRequestProperties(toMap(headers));
        DefaultMediaSourceFactory factory = new DefaultMediaSourceFactory(http);
        DrmSessionManager custom = customDrm(request.optJSONObject("drm"));
        if (custom != null) factory.setDrmSessionManagerProvider(item -> custom);
        return factory;
    }

    /** Session manager for services with a custom license format; null = ExoPlayer's default handling. */
    private static DrmSessionManager customDrm(@Nullable JSONObject drm) {
        if (drm == null) return null;
        JSONObject servers = drm.optJSONObject("servers");
        JSONObject formats = drm.optJSONObject("formats");
        if (servers == null || formats == null) return null;
        // same preference order as buildMediaItem()
        String keySystem = servers.has(WIDEVINE) ? WIDEVINE : PLAYREADY;
        JSONObject format = formats.optJSONObject(keySystem);
        if (format == null) return null;

        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory();
        HttpMediaDrmCallback callback = new HttpMediaDrmCallback(
                servers.optString(keySystem), () -> new LicenseFormat(http.createDataSource(), format));
        JSONObject headers = drm.optJSONObject("headers");
        JSONObject own = headers != null ? headers.optJSONObject(keySystem) : null;
        if (own != null) {
            for (Map.Entry<String, String> header : toMap(own).entrySet()) {
                // a User-Agent request property overrides the data source's default one
                callback.setKeyRequestProperty(header.getKey(), header.getValue());
            }
        }
        return new DefaultDrmSessionManager.Builder()
                .setUuidAndExoMediaDrmProvider(
                        WIDEVINE.equals(keySystem) ? C.WIDEVINE_UUID : C.PLAYREADY_UUID,
                        FrameworkMediaDrm.DEFAULT_PROVIDER)
                .build(callback);
    }

    /** Returns null (after reporting through the sink) when the request cannot be played. */
    static MediaItem buildMediaItem(JSONObject request, ErrorSink sink) {
        String url = request.optString("url");
        MediaItem.Builder builder = new MediaItem.Builder().setUri(url);

        String mime = mimeTypeOf(url);
        if (mime != null) builder.setMimeType(mime);

        JSONObject drm = request.optJSONObject("drm");
        if (drm != null) {
            JSONObject servers = drm.optJSONObject("servers");
            JSONObject headers = drm.optJSONObject("headers");
            String keySystem = null;
            UUID uuid = null;
            if (servers != null && servers.has(WIDEVINE)) {
                keySystem = WIDEVINE;
                uuid = C.WIDEVINE_UUID;
            } else if (servers != null && servers.has(PLAYREADY)) {
                keySystem = PLAYREADY;
                uuid = C.PLAYREADY_UUID;
            }
            if (keySystem == null) {
                sink.onError("DRM: kein unterstütztes Schlüsselsystem (Widevine/PlayReady)");
                return null;
            }
            MediaItem.DrmConfiguration.Builder drmBuilder = new MediaItem.DrmConfiguration.Builder(uuid)
                    .setLicenseUri(servers.optString(keySystem));
            JSONObject licenseHeaders = headers != null ? headers.optJSONObject(keySystem) : null;
            if (licenseHeaders != null) drmBuilder.setLicenseRequestHeaders(toMap(licenseHeaders));
            builder.setDrmConfiguration(drmBuilder.build());
        }
        return builder.build();
    }

    /** DASH/HLS by extension (query ignored); anything else (e.g. MPEG-TS) is sniffed by ExoPlayer. */
    static String mimeTypeOf(String url) {
        int q = url.indexOf('?');
        String path = (q >= 0 ? url.substring(0, q) : url).toLowerCase(Locale.ROOT);
        if (path.endsWith(".mpd")) return MimeTypes.APPLICATION_MPD;
        if (path.endsWith(".m3u8")) return MimeTypes.APPLICATION_M3U8;
        String lower = url.toLowerCase(Locale.ROOT);
        if (lower.contains(".mpd")) return MimeTypes.APPLICATION_MPD;
        if (lower.contains(".m3u8")) return MimeTypes.APPLICATION_M3U8;
        return null;
    }

    // ------------------------------------------------------------ timeshift

    /**
     * Wall-clock time (ms since the Unix epoch) at {@code positionMs} of the current window, or -1
     * when the stream has no wall-clock timeline. Live DASH with availabilityStartTime 1970 (the
     * Magenta origin) gives window start + position = real time, which is what lets plain live and
     * the timeshift stream be lined up on the same picture.
     */
    static long epochAt(@NonNull Player player, long positionMs) {
        Timeline timeline = player.getCurrentTimeline();
        if (timeline.isEmpty()) return -1L;
        Timeline.Window window = timeline.getWindow(player.getCurrentMediaItemIndex(), new Timeline.Window());
        if (window.isPlaceholder || window.windowStartTimeMs == C.TIME_UNSET) return -1L;
        return window.windowStartTimeMs + positionMs;
    }

    /** Wall-clock time of the playhead, -1 when unknown. */
    static long playheadEpochMs(@NonNull Player player) {
        return epochAt(player, player.getCurrentPosition());
    }

    /**
     * One-shot: as soon as the first real timeline of a newly started item is known, moves the
     * playhead to a wall-clock time (startEpochMs) or, without one, to a distance behind the live
     * edge (startBehindLiveMs). Used when plain live is swapped for the timeshift stream and must
     * continue at the same picture. -1 = not given.
     */
    static final class StartAt implements Player.Listener {
        private final ExoPlayer player;
        private final long startEpochMs;
        private final long startBehindLiveMs;
        private boolean done;

        StartAt(ExoPlayer player, long startEpochMs, long startBehindLiveMs) {
            this.player = player;
            this.startEpochMs = startEpochMs;
            this.startBehindLiveMs = startBehindLiveMs;
        }

        @Override
        public void onTimelineChanged(@NonNull Timeline timeline, int reason) {
            if (done || timeline.isEmpty()) return;
            Timeline.Window window = timeline.getWindow(player.getCurrentMediaItemIndex(), new Timeline.Window());
            if (window.isPlaceholder) return; // the real timeline arrives with the manifest
            done = true;
            player.removeListener(this);
            long duration = window.getDurationMs();
            long target;
            if (startEpochMs > 0 && window.windowStartTimeMs != C.TIME_UNSET) {
                target = startEpochMs - window.windowStartTimeMs;
            } else if (startBehindLiveMs >= 0 && duration != C.TIME_UNSET) {
                target = duration - startBehindLiveMs;
            } else {
                return; // nothing to line up with: the stream starts where it normally does
            }
            target = Math.max(0L, duration == C.TIME_UNSET ? target : Math.min(target, duration));
            player.seekTo(target);
        }

        /** Stops waiting (a different item was started meanwhile). */
        void cancel() {
            done = true;
            player.removeListener(this);
        }
    }

    /** A StartAt for the request's startEpochMs / startBehindLiveMs, or null when it names neither. */
    @Nullable
    static StartAt startAt(@NonNull ExoPlayer player, @NonNull JSONObject request) {
        long epoch = request.has("startEpochMs") ? (long) request.optDouble("startEpochMs", -1) : -1L;
        long behind = request.has("startBehindLiveMs") ? (long) request.optDouble("startBehindLiveMs", -1) : -1L;
        if (epoch <= 0 && behind < 0) return null;
        return new StartAt(player, epoch, behind);
    }

    static Map<String, String> toMap(JSONObject json) {
        Map<String, String> map = new HashMap<>();
        Iterator<String> keys = json.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            map.put(key, json.optString(key));
        }
        return map;
    }

    static String describe(PlaybackException error) {
        int code = error.errorCode;
        String prefix = (code >= 6000 && code < 7000) ? "DRM-Fehler" : "Wiedergabefehler";
        StringBuilder sb = new StringBuilder(prefix)
                .append(" ").append(error.getErrorCodeName()).append(" (").append(code).append(")");
        Throwable cause = error.getCause();
        if (cause != null && cause.getMessage() != null) sb.append("\n").append(cause.getMessage());
        return sb.toString();
    }
}
