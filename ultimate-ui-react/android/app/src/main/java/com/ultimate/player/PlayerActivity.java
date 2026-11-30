package com.ultimate.player;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;

import org.json.JSONException;
import org.json.JSONObject;


/**
 * Full-screen ExoPlayer (Media3). Request JSON (see NativePlayerPlugin):
 * {
 *   "url": "...mpd | ...m3u8 | ...ts", "title": "...", "subtitle": "...",
 *   "drm": { "servers": {"com.widevine.alpha": "https://license"},
 *            "headers": {"com.widevine.alpha": {"CID": "..."}} },   // optional
 *   "headers": {"Referer": "..."}                                    // optional, manifest + segments
 * }
 */
@OptIn(markerClass = UnstableApi.class)
public class PlayerActivity extends AppCompatActivity {

    public static final String EXTRA_REQUEST = "request";

    private JSONObject request;
    private ExoPlayer player;
    private PlayerView playerView;
    private TextView titleView;
    private TextView closeView;
    private TextView errorView;
    private long resumePosition = C.TIME_UNSET;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String raw = getIntent().getStringExtra(EXTRA_REQUEST);
        try {
            request = new JSONObject(raw == null ? "{}" : raw);
        } catch (JSONException e) {
            finish();
            return;
        }
        if (request.optString("url", "").isEmpty()) {
            finish();
            return;
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
        buildLayout();
        hideSystemBars();
    }

    private void buildLayout() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        playerView = new PlayerView(this);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        root.addView(playerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        String title = request.optString("title", "");
        String subtitle = request.optString("subtitle", "");
        titleView = overlayText(subtitle.isEmpty() ? title : title + "\n" + subtitle, 16);
        FrameLayout.LayoutParams titleParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.START);
        titleParams.setMarginEnd(dp(72));
        root.addView(titleView, titleParams);

        closeView = overlayText("\u2715", 20);
        closeView.setOnClickListener(v -> finish());
        root.addView(closeView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.END));

        errorView = overlayText("", 16);
        errorView.setGravity(Gravity.CENTER);
        errorView.setVisibility(View.GONE);
        root.addView(errorView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER));

        // Title and close button follow the controller (shown on tap, hidden after a few seconds).
        playerView.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) visibility -> {
            titleView.setVisibility(visibility);
            closeView.setVisibility(visibility);
        });

        setContentView(root);
    }

    private TextView overlayText(String text, int sp) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(Color.WHITE);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        tv.setBackgroundColor(Color.argb(120, 0, 0, 0));
        tv.setPadding(dp(16), dp(10), dp(16), dp(10));
        return tv;
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private void hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat controller =
                WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsetsCompat.Type.systemBars());
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onStart() {
        super.onStart();
        initPlayer();
    }

    @Override
    protected void onStop() {
        super.onStop();
        releasePlayer();
    }

    private void initPlayer() {
        if (player != null) return;

        player = PlayerSupport.playerBuilder(this)
                .setMediaSourceFactory(PlayerSupport.mediaSourceFactory(request))
                .build();
        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(@NonNull PlaybackException error) {
                showError(PlayerSupport.describe(error));
            }
        });
        playerView.setPlayer(player);

        MediaItem item = PlayerSupport.buildMediaItem(request, this::showError);
        if (item == null) return; // buildMediaItem() already showed the reason
        player.setMediaItem(item);
        if (resumePosition != C.TIME_UNSET) player.seekTo(resumePosition);
        player.prepare();
        player.setPlayWhenReady(true);
    }

    private void releasePlayer() {
        if (player == null) return;
        // Recorded content resumes where it was; live streams rejoin the live edge.
        resumePosition = player.isCurrentMediaItemDynamic() ? C.TIME_UNSET : player.getCurrentPosition();
        playerView.setPlayer(null);
        player.release();
        player = null;
    }

    private void showError(String message) {
        errorView.setText(message);
        errorView.setVisibility(View.VISIBLE);
    }
}
