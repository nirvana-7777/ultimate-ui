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
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DecoderReuseEvaluation;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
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
                .setBufferDurationsMs(15_000, 30_000, 1_500, 3_000)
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
            android.util.Log.i("UltimatePlayer", "video decoder " + decoderName + " hardware=" + isHardware());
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
        return new DefaultMediaSourceFactory(http);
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
