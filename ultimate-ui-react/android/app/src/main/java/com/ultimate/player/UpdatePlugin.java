package com.ultimate.player;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** check({url}) compares version.json with the installed app; install({url, sha256}) downloads and opens the installer. */
@CapacitorPlugin(name = "AppUpdate")
public class UpdatePlugin extends Plugin {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void check(PluginCall call) {
        String url = call.getString("url", "");
        worker.execute(() -> {
            try {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                fetch(url, bytes, null);
                JSONObject remote = new JSONObject(bytes.toString("UTF-8"));
                PackageInfo own = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
                JSObject result = new JSObject();
                result.put("current", own.versionName);
                result.put("latest", remote.getString("versionName"));
                result.put("available", remote.getLong("versionCode") > PackageInfoCompat.getLongVersionCode(own));
                result.put("apkUrl", new URL(new URL(url), remote.getString("apkUrl")).toString());
                result.put("sha256", remote.getString("sha256"));
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Update-Prüfung fehlgeschlagen: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void install(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName())));
                call.reject("Installation erlauben, dann erneut versuchen");
            } catch (ActivityNotFoundException e) {
                call.reject("Bitte in den Android-Einstellungen 'Unbekannte Apps installieren' für UltimateTV erlauben");
            }
            return;
        }
        worker.execute(() -> {
            try {
                File apk = new File(ctx.getCacheDir(), "update.apk");
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                try (OutputStream out = new FileOutputStream(apk)) {
                    fetch(call.getString("url", ""), out, digest);
                }
                StringBuilder hex = new StringBuilder();
                for (byte b : digest.digest()) hex.append(String.format("%02x", b));
                if (!hex.toString().equalsIgnoreCase(call.getString("sha256", ""))) throw new IOException("Prüfsumme falsch");
                PackageInfo info = ctx.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                if (info == null || !ctx.getPackageName().equals(info.packageName)) throw new IOException("Falsches Paket");
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                call.resolve();
            } catch (Exception e) {
                call.reject("Update fehlgeschlagen: " + e.getMessage(), e);
            }
        });
    }

    private static void fetch(String url, OutputStream out, MessageDigest digest) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setConnectTimeout(10000);
        con.setReadTimeout(30000);
        con.setUseCaches(false);
        try {
            if (con.getResponseCode() != 200) throw new IOException("HTTP " + con.getResponseCode());
            try (InputStream in = con.getInputStream()) {
                byte[] buffer = new byte[65536];
                for (int n; (n = in.read(buffer)) != -1; ) {
                    out.write(buffer, 0, n);
                    if (digest != null) digest.update(buffer, 0, n);
                }
            }
        } finally {
            con.disconnect();
        }
    }
}
