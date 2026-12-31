package com.ultimate.player;

import android.net.Uri;
import android.util.Base64;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.TransferListener;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

/**
 * Custom license request/response formats (see src/lib/drmFormat.ts, which validates them).
 * Sits under HttpMediaDrmCallback as a DataSource: rewrites the POST body and unwraps the answer.
 */
@OptIn(markerClass = UnstableApi.class)
final class LicenseFormat implements DataSource {

    private final DataSource upstream;
    private final JSONObject format;
    private Uri uri;
    private byte[] data = new byte[0];
    private int position;

    LicenseFormat(DataSource upstream, JSONObject format) {
        this.upstream = upstream;
        this.format = format;
    }

    @Override
    public void addTransferListener(@NonNull TransferListener listener) {
        upstream.addTransferListener(listener);
    }

    @Override
    public long open(@NonNull DataSpec spec) throws IOException {
        uri = spec.uri;
        position = 0;
        try {
            DataSpec request = spec.httpBody == null
                    ? spec
                    : spec.buildUpon().setHttpBody(wrap(spec.httpBody)).build();
            upstream.open(request);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int read;
            while ((read = upstream.read(buffer, 0, buffer.length)) != C.RESULT_END_OF_INPUT) {
                out.write(buffer, 0, read);
            }
            data = unwrap(out.toByteArray());
        } finally {
            upstream.close();
        }
        return data.length;
    }

    @Override
    public int read(@NonNull byte[] target, int offset, int length) {
        if (length == 0) return 0;
        if (position >= data.length) return C.RESULT_END_OF_INPUT;
        int count = Math.min(length, data.length - position);
        System.arraycopy(data, position, target, offset, count);
        position += count;
        return count;
    }

    @Override
    public Uri getUri() {
        return uri;
    }

    @NonNull
    @Override
    public Map<String, List<String>> getResponseHeaders() {
        return upstream.getResponseHeaders();
    }

    @Override
    public void close() {
        data = new byte[0];
    }

    // ISO-8859-1 maps bytes 1:1 to chars, so a raw challenge survives the string handling.
    private byte[] wrap(byte[] challenge) {
        String raw = new String(challenge, StandardCharsets.ISO_8859_1);
        String b64 = Base64.encodeToString(challenge, Base64.NO_WRAP);
        String body = new String(
                format.optString("reqData", "{CHA-RAW}").getBytes(StandardCharsets.UTF_8),
                StandardCharsets.ISO_8859_1);
        if (body.contains("{CHA-RAW}")) body = body.replace("{CHA-RAW}", raw);
        else if (body.contains("{CHA-B64}")) body = body.replace("{CHA-B64}", b64);
        else if (body.contains("{CHA-B64U}")) body = body.replace("{CHA-B64U}", Uri.encode(b64));

        JSONArray wrappers = format.optJSONArray("wrapper");
        for (int i = 0; wrappers != null && i < wrappers.length(); i++) {
            body = "base64".equals(wrappers.optString(i))
                    ? Base64.encodeToString(body.getBytes(StandardCharsets.ISO_8859_1), Base64.NO_WRAP)
                    // encode the bytes, not the chars (Uri.encode would UTF-8 them again)
                    : percentEncode(body.getBytes(StandardCharsets.ISO_8859_1));
        }
        return body.getBytes(StandardCharsets.ISO_8859_1);
    }

    private static String percentEncode(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte b : bytes) {
            char c = (char) (b & 0xff);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                    || "-_.!~*'()".indexOf(c) >= 0) {
                out.append(c);
            } else {
                out.append(String.format(java.util.Locale.ROOT, "%%%02X", b & 0xff));
            }
        }
        return out.toString();
    }

    private byte[] unwrap(byte[] response) throws IOException {
        byte[] result = response;
        JSONArray steps = format.optJSONArray("unwrapper");
        for (int i = 0; steps != null && i < steps.length(); i++) {
            String text = new String(result, StandardCharsets.UTF_8);
            try {
                if ("base64".equals(steps.optString(i))) {
                    result = Base64.decode(text.trim(), Base64.DEFAULT);
                } else {
                    result = jsonValue(new JSONObject(text)).getBytes(StandardCharsets.UTF_8);
                }
            } catch (Exception e) {
                throw new IOException("Keine Lizenz in der Antwort: "
                        + text.substring(0, Math.min(text.length(), 300)), e);
            }
        }
        return result;
    }

    private String jsonValue(JSONObject json) throws Exception {
        String path = format.optString("pathData");
        if (format.optBoolean("traverse")) {
            String hit = find(json, path);
            if (hit == null) throw new IOException(path + " fehlt");
            return hit;
        }
        String[] keys = path.replaceAll("^/+|/+$", "").split("/");
        for (int i = 0; i < keys.length - 1; i++) json = json.getJSONObject(keys[i]);
        return json.getString(keys[keys.length - 1]);
    }

    private static String find(Object node, String key) {
        if (node instanceof JSONObject) {
            JSONObject object = (JSONObject) node;
            if (object.opt(key) instanceof String) return object.optString(key);
            for (Iterator<String> it = object.keys(); it.hasNext(); ) {
                String hit = find(object.opt(it.next()), key);
                if (hit != null) return hit;
            }
        } else if (node instanceof JSONArray) {
            JSONArray array = (JSONArray) node;
            for (int i = 0; i < array.length(); i++) {
                String hit = find(array.opt(i), key);
                if (hit != null) return hit;
            }
        }
        return null;
    }
}
