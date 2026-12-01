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
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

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
    /** Something was playing when the app went to the background: rejoin on resume. */
    private boolean resumeEmbedded;
    /** Subtitles stay off until the TV settings switch them on. */
    private boolean subtitlesEnabled = false;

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
        embedded.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_BUFFERING) emitState("buffering", null);
                else if (state == Player.STATE_READY) emitState("playing", null);
                else if (state == Player.STATE_ENDED) emitState("ended", null);
            }

            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                emitState("error", PlayerSupport.describe(error));
            }
        });
        applySubtitles();
        embeddedView.setPlayer(embedded);
    }

    /** Must run on the UI thread. Survives channel changes: track selection parameters belong to the player. */
    private void applySubtitles() {
        if (embedded == null) return;
        embedded.setTrackSelectionParameters(embedded.getTrackSelectionParameters()
                .buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !subtitlesEnabled)
                .build());
    }

    @PluginMethod
    public void setSubtitlesEnabled(PluginCall call) {
        subtitlesEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        getActivity().runOnUiThread(() -> {
            applySubtitles();
            call.resolve();
        });
    }

    @PluginMethod
    public void embeddedPlay(PluginCall call) {
        final org.json.JSONObject request = call.getData();
        getActivity().runOnUiThread(() -> {
            try {
                ensureEmbedded();
                MediaItem item = PlayerSupport.buildMediaItem(request, message -> emitState("error", message));
                if (item == null) {
                    call.resolve();
                    return;
                }
                embedded.setMediaSource(PlayerSupport.mediaSourceFactory(request).createMediaSource(item));
                embedded.prepare();
                embedded.setPlayWhenReady(true);
                resumeEmbedded = true;
                call.resolve();
            } catch (Exception e) {
                call.reject("Wiedergabe konnte nicht gestartet werden: " + e.getMessage(), e);
            }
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
