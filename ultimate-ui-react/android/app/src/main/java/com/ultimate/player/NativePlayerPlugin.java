package com.ultimate.player;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * JS bridge (src/lib/nativePlayer.ts):
 *   play({url, title, subtitle?, drm?, headers?})  opens the ExoPlayer activity
 *   download({url, filename})                      hands a URL to DownloadManager
 */
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {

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
}
