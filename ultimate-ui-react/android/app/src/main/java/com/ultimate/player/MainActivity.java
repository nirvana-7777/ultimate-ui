package com.ultimate.player;

import android.app.UiModeManager;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.widget.ImageView;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {

    /** Android TV UI active: remote keys and Back are forwarded to the web app. */
    private boolean tvRemote = false;
    private OnBackPressedCallback tvBack;

    // ---- UltimateTV splash overlay (all devices; portrait/landscape artwork via drawable-port) ----
    private static final long SPLASH_MIN_MS = 2000;
    private static final long SPLASH_MAX_MS = 10000;
    private static final long SPLASH_FADE_MS = 400;
    private final Handler splashHandler = new Handler(Looper.getMainLooper());
    private ImageView splashView;
    private long splashShownAt;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before super.onCreate().
        registerPlugin(NativePlayerPlugin.class);
        registerPlugin(UpdatePlugin.class);
        super.onCreate(savedInstanceState);

        // Added after Capacitor's own callback, so it is asked first while enabled.
        tvBack = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                emitKey("back");
            }
        };
        getOnBackPressedDispatcher().addCallback(this, tvBack);

        showSplash();
    }

    private boolean isTelevision() {
        UiModeManager uiMode = (UiModeManager) getSystemService(UI_MODE_SERVICE);
        return (uiMode != null && uiMode.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION)
                || getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
    }

    /** Full-screen splash above the WebView until the web app reports it is ready (or the timeout hits). */
    private void showSplash() {
        splashView = new ImageView(this);
        splashView.setImageResource(R.drawable.ultimate_splash);
        splashView.setScaleType(ImageView.ScaleType.CENTER_CROP);
        splashView.setBackgroundResource(R.color.ultimate_splash_bg);
        splashView.setFocusable(false);
        splashView.setClickable(false);
        addContentView(splashView, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        splashShownAt = System.currentTimeMillis();
        splashHandler.postDelayed(this::hideSplash, SPLASH_MAX_MS);
    }

    /** Fades the splash out, but never before SPLASH_MIN_MS so it does not just flicker. Safe to call repeatedly. */
    void hideSplash() {
        if (splashView == null) return;
        long wait = SPLASH_MIN_MS - (System.currentTimeMillis() - splashShownAt);
        if (wait > 0) {
            splashHandler.postDelayed(this::hideSplash, wait);
            return;
        }
        final ImageView view = splashView;
        splashView = null;
        splashHandler.removeCallbacksAndMessages(null);
        view.animate().alpha(0f).setDuration(SPLASH_FADE_MS).withEndAction(() -> {
            if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        }).start();
    }

    void setTvRemote(boolean enabled) {
        tvRemote = enabled;
        if (tvBack != null) tvBack.setEnabled(enabled);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (tvRemote) {
            // Rewind reports press and release: the web app tells a long press from a short one.
            if (event.getKeyCode() == KeyEvent.KEYCODE_MEDIA_REWIND) {
                if (event.getAction() == KeyEvent.ACTION_UP) emitKey("rewindUp");
                else if (event.getRepeatCount() == 0) emitKey("rewindDown");
                return true;
            }
            String name = keyName(event.getKeyCode());
            if (name != null) {
                if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) emitKey(name);
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    /** Keys a WebView does not (reliably) turn into DOM key events. D-pad, OK and digits arrive as normal keys. */
    private static String keyName(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_CHANNEL_UP:
                return "channelUp";
            case KeyEvent.KEYCODE_CHANNEL_DOWN:
                return "channelDown";
            case KeyEvent.KEYCODE_GUIDE:
                return "guide";
            case KeyEvent.KEYCODE_INFO:
                return "info";
            case KeyEvent.KEYCODE_MENU:
                return "menu";
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                return "playPause";
            case KeyEvent.KEYCODE_MEDIA_STOP:
                return "stop";
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                return "fastForward";
            case KeyEvent.KEYCODE_LAST_CHANNEL:
                return "lastChannel";
            case KeyEvent.KEYCODE_PROG_RED:
                return "red";
            case KeyEvent.KEYCODE_PROG_GREEN:
                return "green";
            case KeyEvent.KEYCODE_PROG_YELLOW:
                return "yellow";
            case KeyEvent.KEYCODE_PROG_BLUE:
                return "blue";
            default:
                return null;
        }
    }

    private void emitKey(String key) {
        PluginHandle handle = getBridge().getPlugin("NativePlayer");
        if (handle != null && handle.getInstance() instanceof NativePlayerPlugin) {
            ((NativePlayerPlugin) handle.getInstance()).emitKey(key);
        }
    }
}
