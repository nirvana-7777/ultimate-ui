package com.ultimate.player;

import android.app.Activity;
import android.app.DownloadManager;
import android.app.UiModeManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.source.LoadEventInfo;
import androidx.media3.exoplayer.source.MediaLoadData;
import androidx.media3.ui.PlayerView;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;

/**
 * JS bridge (src/lib/nativePlayer.ts).
 *
 * Phone / tablet:
 *   play({url, title, subtitle?, drm?, headers?})   full-screen ExoPlayer activity
 *   download({url, filename})                       hands a URL to DownloadManager
 *
 * Android TV (the UI is drawn by the WebView on top of the video):
 *   deviceInfo()                                    {tv: boolean}
 *   setRemoteMode({enabled})                        forward remote keys + Back to JS (event "tvKey")
 *   embeddedPlay(request) / embeddedStop()          ExoPlayer in a view BEHIND the transparent WebView
 *   embeddedLayout({fullscreen, x, y, width, height})   video full screen or in a rectangle (pixels)
 *   playbackInfo()                                  {decoder, hardware, codec, width, height, droppedFrames}
 *   setSubtitlesEnabled({enabled})                  subtitles on/off (default off)
 *   setAudioPreferences({language, quality})        preferred audio language ("" = auto) and quality (auto | stereo | ac3)
 *   playerStatus()                                  {positionMs, durationMs (-1 = unknown), playing, seekable, live,
 *                                                    epochMs (wall-clock time of the playhead, -1 = unknown),
 *                                                    liveOffsetMs (distance behind the live edge, -1 = unknown)}
 *   embeddedPlay(request) additionally takes startEpochMs | startBehindLiveMs (where to continue, used when plain
 *                                                    live is swapped for the timeshift stream) and startPaused
 *   embeddedPlayPause({playing?})                   toggles (or sets) play/pause, resolves {playing}
 *   embeddedSeekTo({positionMs})                    seeks within the current stream
 *   getTracks()                                     {audio: [...], text: [...], textEnabled}
 *   selectAudioTrack({index}) / selectTextTrack({index})   index from getTracks(); text -1 = subtitles off
 *   exitApp()
 *   events: "embeddedState" {state: buffering|playing|ended|error|stopped, message?}, "tvKey" {key}
 */
@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {

    private FrameLayout embeddedContainer;
    private PlayerView embeddedView;
    private ExoPlayer embedded;
    private final PlayerSupport.PlaybackProbe probe = new PlayerSupport.PlaybackProbe();

    /** Start-up milestones of the current stream, each reported once (for the zap timing line). */
    private final java.util.Set<String> sentMarks = new java.util.HashSet<>();
    private final AnalyticsListener zapMarks = new AnalyticsListener() {
        @Override
        public void onLoadCompleted(@NonNull EventTime time, @NonNull LoadEventInfo info, @NonNull MediaLoadData data) {
            if (data.dataType == C.DATA_TYPE_MANIFEST) mark("mpd");
            else if (data.dataType == C.DATA_TYPE_MEDIA) mark("segment");
        }

        @Override
        public void onDrmKeysLoaded(@NonNull EventTime time) {
            mark("license");
        }

        @Override
        public void onVideoDecoderInitialized(@NonNull EventTime time, @NonNull String name, long at, long duration) {
            mark("decoder");
        }

        private void mark(String name) {
            if (sentMarks.add(name)) emitState("mark", name);
        }
    };
    /** Waits for the first real timeline of the item just started, to seek to its start position. */
    private PlayerSupport.StartAt pendingStart;
    /** Something was playing when the app went to the background: rejoin on resume. */
    private boolean resumeEmbedded;
    /** Subtitles stay off until the TV settings switch them on. */
    private boolean subtitlesEnabled = false;
    /** Preferred audio language ("" = whatever the stream marks as default) and quality: auto | stereo | ac3. */
    private String audioLanguage = "";
    private String audioQuality = "auto";

    // ------------------------------------------------------------------ phone

    @PluginMethod
    public void play(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url fehlt");
            return;
        }
        Intent intent = new Intent(getContext(), PlayerActivity.class);
        // The whole call payload travels as JSON; PlayerActivity parses what it needs.
        intent.putExtra(PlayerActivity.EXTRA_REQUEST, call.getData().toString());
        getActivity().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("url fehlt");
            return;
        }
        String filename = call.getString("filename", "download.ts").replaceAll("[^A-Za-z0-9._-]", "_");
        try {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setTitle(filename);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
            DownloadManager manager = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            manager.enqueue(request);
            call.resolve();
        } catch (Exception e) {
            call.reject("Download konnte nicht gestartet werden: " + e.getMessage(), e);
        }
    }

    // --------------------------------------------------------------------- TV

    @PluginMethod
    public void deviceInfo(PluginCall call) {
        UiModeManager uiMode = (UiModeManager) getContext().getSystemService(Context.UI_MODE_SERVICE);
        boolean tv = (uiMode != null && uiMode.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION)
                || getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
        JSObject result = new JSObject();
        result.put("tv", tv);
        call.resolve(result);
    }

    @PluginMethod
    public void setRemoteMode(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Activity activity = getActivity();
        if (activity instanceof MainActivity) ((MainActivity) activity).setTvRemote(enabled);
        // The TV page is see-through: the black video view must exist below it from the first frame.
        if (enabled) activity.runOnUiThread(this::ensureEmbedded);
        call.resolve();
    }

    /** The TV web app is ready: fade out the UltimateTV splash overlay. No-op on phones. */
    @PluginMethod
    public void log(PluginCall call) {
        android.util.Log.i("UltimateZap", call.getString("message", ""));
        call.resolve();
    }

    @PluginMethod
    public void hideSplash(PluginCall call) {
        Activity activity = getActivity();
        if (activity instanceof MainActivity) activity.runOnUiThread(((MainActivity) activity)::hideSplash);
        call.resolve();
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        getActivity().finish();
        call.resolve();
    }

    /** Called by MainActivity for remote keys the WebView would not deliver (channel +/-, guide, ...). */
    void emitKey(String key) {
        JSObject data = new JSObject();
        data.put("key", key);
        notifyListeners("tvKey", data);
    }

    private void emitState(String state, String message) {
        JSObject data = new JSObject();
        data.put("state", state);
        if (message != null) data.put("message", message);
        notifyListeners("embeddedState", data);
    }

    /** Must run on the UI thread. */
    private void ensureEmbedded() {
        if (embedded != null) return;
        Activity activity = getActivity();
        WebView webView = getBridge().getWebView();
        ViewGroup parent = (ViewGroup) webView.getParent();

        // Own FrameLayout as the host: positions in pixels work whatever the parent's layout type is.
        embeddedContainer = new FrameLayout(activity);
        embeddedContainer.setBackgroundColor(Color.BLACK);
        embeddedView = new PlayerView(activity);
        embeddedView.setUseController(false);
        embeddedView.setFocusable(false);
        embeddedView.setClickable(false);
        embeddedContainer.addView(embeddedView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        embeddedContainer.setFocusable(false);

        // Index 0 = below the WebView; the WebView turns transparent so the UI is drawn over the video.
        parent.addView(embeddedContainer, 0, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(Color.TRANSPARENT);
        webView.requestFocus(View.FOCUS_DOWN);

        embedded = PlayerSupport.playerBuilder(activity).build();
        embedded.addAnalyticsListener(probe);
        embedded.addAnalyticsListener(zapMarks);
        embedded.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_BUFFERING) emitState("buffering", null);
                else if (state == Player.STATE_READY) emitState("playing", null);
                else if (state == Player.STATE_ENDED) emitState("ended", null);
            }

            @Override
            public void onRenderedFirstFrame() {
                emitState("firstframe", null);
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                emitState("error", PlayerSupport.describe(error));
            }
        });
        applyTrackParams();
        embeddedView.setPlayer(embedded);
    }

    /**
     * Must run on the UI thread. Applies the viewer's settings (subtitles on/off, preferred audio
     * language and quality) and drops any track picked by hand for the previous stream, so the
     * settings are what every new stream starts with.
     */
    private void applyTrackParams() {
        if (embedded == null) return;
        TrackSelectionParameters.Builder builder = embedded.getTrackSelectionParameters()
                .buildUpon()
                .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !subtitlesEnabled)
                .setPreferredAudioLanguage(audioLanguage.isEmpty() ? null : audioLanguage);
        if ("stereo".equals(audioQuality)) {
            builder.setMaxAudioChannelCount(2).setPreferredAudioMimeTypes();
        } else if ("ac3".equals(audioQuality)) {
            builder.setMaxAudioChannelCount(Integer.MAX_VALUE)
                    .setPreferredAudioMimeTypes(MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3);
        } else {
            builder.setMaxAudioChannelCount(Integer.MAX_VALUE).setPreferredAudioMimeTypes();
        }
        embedded.setTrackSelectionParameters(builder.build());
    }

    @PluginMethod
    public void setSubtitlesEnabled(PluginCall call) {
        subtitlesEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        getActivity().runOnUiThread(() -> {
            applyTrackParams();
            call.resolve();
        });
    }

    @PluginMethod
    public void setAudioPreferences(PluginCall call) {
        String language = call.getString("language", "");
        String quality = call.getString("quality", "auto");
        audioLanguage = language == null ? "" : language.trim();
        audioQuality = quality == null ? "auto" : quality;
        getActivity().runOnUiThread(() -> {
            applyTrackParams();
            call.resolve();
        });
    }

    @PluginMethod
    public void embeddedPlay(PluginCall call) {
        final org.json.JSONObject request = call.getData();
        getActivity().runOnUiThread(() -> {
            sentMarks.clear();
            try {
                ensureEmbedded();
                MediaItem item = PlayerSupport.buildMediaItem(request, message -> emitState("error", message));
                if (item == null) {
                    call.resolve();
                    return;
                }
                applyTrackParams();
                // A start position from an earlier, unfinished request must not hit this item.
                if (pendingStart != null) pendingStart.cancel();
                pendingStart = PlayerSupport.startAt(embedded, request);
                if (pendingStart != null) embedded.addListener(pendingStart);
                embedded.setMediaSource(PlayerSupport.mediaSourceFactory(request).createMediaSource(item));
                embedded.prepare();
                embedded.setPlayWhenReady(!request.optBoolean("startPaused", false));
                resumeEmbedded = true;
                call.resolve();
            } catch (Exception e) {
                call.reject("Wiedergabe konnte nicht gestartet werden: " + e.getMessage(), e);
            }
        });
    }

    // ------------------------------------------------ transport and tracks

    /** Position, duration and state of the running stream (transport bar of catchup / recordings). */
    @PluginMethod
    public void playerStatus(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            if (embedded == null) {
                result.put("positionMs", 0);
                result.put("durationMs", -1);
                result.put("playing", false);
                result.put("seekable", false);
                result.put("live", false);
                result.put("epochMs", -1L);
                result.put("liveOffsetMs", -1L);
            } else {
                long duration = embedded.getDuration();
                result.put("positionMs", Math.max(0L, embedded.getCurrentPosition()));
                result.put("durationMs", duration == C.TIME_UNSET ? -1L : duration);
                result.put("playing", embedded.getPlayWhenReady());
                result.put("seekable", embedded.isCurrentMediaItemSeekable());
                result.put("live", embedded.isCurrentMediaItemLive());
                long liveOffset = embedded.getCurrentLiveOffset();
                result.put("epochMs", PlayerSupport.playheadEpochMs(embedded));
                result.put("liveOffsetMs", liveOffset == C.TIME_UNSET ? -1L : liveOffset);
            }
            call.resolve(result);
        });
    }

    /** Toggles pause, or sets it when "playing" is given. Resolves {playing} with the new state. */
    @PluginMethod
    public void embeddedPlayPause(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            if (embedded == null) {
                result.put("playing", false);
                call.resolve(result);
                return;
            }
            boolean play = call.hasOption("playing")
                    ? Boolean.TRUE.equals(call.getBoolean("playing", true))
                    : !embedded.getPlayWhenReady();
            embedded.setPlayWhenReady(play);
            result.put("playing", play);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void embeddedSeekTo(PluginCall call) {
        final double requested = call.getDouble("positionMs", 0.0);
        getActivity().runOnUiThread(() -> {
            if (embedded != null && embedded.isCurrentMediaItemSeekable()) {
                long position = Math.max(0L, (long) requested);
                long duration = embedded.getDuration();
                if (duration != C.TIME_UNSET) position = Math.min(position, duration);
                embedded.seekTo(position);
            }
            call.resolve();
        });
    }

    /** Supported groups of one type, in the order the indices of getTracks() / select*Track() refer to. */
    private List<Tracks.Group> groupsOf(int trackType) {
        List<Tracks.Group> groups = new ArrayList<>();
        if (embedded == null) return groups;
        for (Tracks.Group group : embedded.getCurrentTracks().getGroups()) {
            if (group.getType() == trackType && group.isSupported()) groups.add(group);
        }
        return groups;
    }

    /** The first playable format of a group (a group is one language / rendition, possibly with several bitrates). */
    private static Format formatOf(Tracks.Group group) {
        for (int i = 0; i < group.length; i++) {
            if (group.isTrackSupported(i)) return group.getTrackFormat(i);
        }
        return group.getTrackFormat(0);
    }

    private static List<Integer> supportedTracksOf(Tracks.Group group) {
        List<Integer> indices = new ArrayList<>();
        for (int i = 0; i < group.length; i++) {
            if (group.isTrackSupported(i)) indices.add(i);
        }
        return indices;
    }

    /** Audio and subtitle tracks of the running stream, for the live TV context menu. */
    @PluginMethod
    public void getTracks(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSArray audio = new JSArray();
            JSArray text = new JSArray();
            boolean textEnabled = false;
            if (embedded != null) {
                textEnabled = !embedded.getTrackSelectionParameters().disabledTrackTypes.contains(C.TRACK_TYPE_TEXT);
                List<Tracks.Group> audioGroups = groupsOf(C.TRACK_TYPE_AUDIO);
                for (int i = 0; i < audioGroups.size(); i++) {
                    Tracks.Group group = audioGroups.get(i);
                    Format format = formatOf(group);
                    JSObject track = new JSObject();
                    track.put("index", i);
                    track.put("language", format.language == null ? "" : format.language);
                    track.put("label", format.label == null ? "" : format.label);
                    track.put("channels", format.channelCount);
                    track.put("codec", format.sampleMimeType == null ? "" : format.sampleMimeType);
                    track.put("bitrate", format.averageBitrate > 0 ? format.averageBitrate : format.bitrate);
                    track.put("descriptive", (format.roleFlags & C.ROLE_FLAG_DESCRIBES_VIDEO) != 0);
                    track.put("selected", group.isSelected());
                    audio.put(track);
                }
                List<Tracks.Group> textGroups = groupsOf(C.TRACK_TYPE_TEXT);
                for (int i = 0; i < textGroups.size(); i++) {
                    Tracks.Group group = textGroups.get(i);
                    Format format = formatOf(group);
                    JSObject track = new JSObject();
                    track.put("index", i);
                    track.put("language", format.language == null ? "" : format.language);
                    track.put("label", format.label == null ? "" : format.label);
                    track.put("forced", (format.selectionFlags & C.SELECTION_FLAG_FORCED) != 0);
                    track.put("hearingImpaired", (format.roleFlags
                            & (C.ROLE_FLAG_CAPTION | C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND)) != 0);
                    track.put("selected", group.isSelected());
                    text.put(track);
                }
            }
            JSObject result = new JSObject();
            result.put("audio", audio);
            result.put("text", text);
            result.put("textEnabled", textEnabled);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void selectAudioTrack(PluginCall call) {
        final int index = call.getInt("index", -1);
        getActivity().runOnUiThread(() -> {
            List<Tracks.Group> groups = groupsOf(C.TRACK_TYPE_AUDIO);
            if (embedded == null || index < 0 || index >= groups.size()) {
                call.reject("Audiospur nicht gefunden");
                return;
            }
            Tracks.Group group = groups.get(index);
            embedded.setTrackSelectionParameters(embedded.getTrackSelectionParameters()
                    .buildUpon()
                    .setOverrideForType(new TrackSelectionOverride(group.getMediaTrackGroup(), supportedTracksOf(group)))
                    .build());
            call.resolve();
        });
    }

    /** index -1 switches subtitles off for this stream; otherwise they are switched on with that track. */
    @PluginMethod
    public void selectTextTrack(PluginCall call) {
        final int index = call.getInt("index", -1);
        getActivity().runOnUiThread(() -> {
            if (embedded == null) {
                call.resolve();
                return;
            }
            TrackSelectionParameters.Builder builder = embedded.getTrackSelectionParameters().buildUpon();
            if (index < 0) {
                builder.clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true);
            } else {
                List<Tracks.Group> groups = groupsOf(C.TRACK_TYPE_TEXT);
                if (index >= groups.size()) {
                    call.reject("Untertitelspur nicht gefunden");
                    return;
                }
                Tracks.Group group = groups.get(index);
                builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .setOverrideForType(new TrackSelectionOverride(group.getMediaTrackGroup(), supportedTracksOf(group)));
            }
            embedded.setTrackSelectionParameters(builder.build());
            call.resolve();
        });
    }

    /** Which decoder is in use right now (TV menu \"Wiedergabe-Info\"). */
    @PluginMethod
    public void playbackInfo(PluginCall call) {
        JSObject result = new JSObject();
        result.put("decoder", probe.decoder);
        result.put("hardware", probe.isHardware());
        result.put("codec", probe.codec);
        result.put("width", probe.width);
        result.put("height", probe.height);
        result.put("droppedFrames", probe.dropped);
        call.resolve(result);
    }

    @PluginMethod
    public void embeddedStop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            resumeEmbedded = false;
            if (pendingStart != null) {
                pendingStart.cancel();
                pendingStart = null;
            }
            if (embedded != null) {
                embedded.stop();
                embedded.clearMediaItems();
            }
            emitState("stopped", null);
            call.resolve();
        });
    }

    @PluginMethod
    public void embeddedLayout(PluginCall call) {
        final boolean fullscreen = Boolean.TRUE.equals(call.getBoolean("fullscreen", true));
        final int x = call.getInt("x", 0);
        final int y = call.getInt("y", 0);
        final int width = call.getInt("width", 0);
        final int height = call.getInt("height", 0);
        getActivity().runOnUiThread(() -> {
            try {
                ensureEmbedded();
                FrameLayout.LayoutParams lp;
                if (fullscreen || width <= 0 || height <= 0) {
                    lp = new FrameLayout.LayoutParams(
                            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT);
                } else {
                    lp = new FrameLayout.LayoutParams(width, height);
                    lp.leftMargin = x;
                    lp.topMargin = y;
                }
                embeddedView.setLayoutParams(lp);
                call.resolve();
            } catch (Exception e) {
                call.reject("Layout fehlgeschlagen: " + e.getMessage(), e);
            }
        });
    }

    @Override
    protected void handleOnPause() {
        // Live TV does not wait in the background: stop, and rejoin the live edge on resume.
        if (embedded != null && resumeEmbedded) embedded.stop();
    }

    @Override
    protected void handleOnResume() {
        if (embedded != null && resumeEmbedded) {
            embedded.prepare();
            embedded.setPlayWhenReady(true);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (embedded != null) {
            embeddedView.setPlayer(null);
            embedded.release();
            embedded = null;
        }
    }
}
