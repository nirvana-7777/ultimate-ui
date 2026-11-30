package com.ultimate.player;

import android.os.Bundle;
import android.view.KeyEvent;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {

    /** Android TV UI active: remote keys and Back are forwarded to the web app. */
    private boolean tvRemote = false;
    private OnBackPressedCallback tvBack;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before super.onCreate().
        registerPlugin(NativePlayerPlugin.class);
        super.onCreate(savedInstanceState);

        // Added after Capacitor's own callback, so it is asked first while enabled.
        tvBack = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                emitKey("back");
            }
        };
        getOnBackPressedDispatcher().addCallback(this, tvBack);
    }

    void setTvRemote(boolean enabled) {
        tvRemote = enabled;
        if (tvBack != null) tvBack.setEnabled(enabled);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (tvRemote) {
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
