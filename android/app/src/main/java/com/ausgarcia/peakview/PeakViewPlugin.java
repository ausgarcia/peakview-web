package com.ausgarcia.peakview;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "PeakView")
public class PeakViewPlugin extends Plugin {

    /** Storage left free when copying files that other apps hand over. */
    private static final long KEEP_FREE_BYTES = 256L * 1024 * 1024;

    private final List<Uri> opened = new ArrayList<>();

    @Override
    public void load() {
        collect(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (collect(intent)) notifyListeners("filesOpened", new JSObject());
    }

    private boolean collect(Intent intent) {
        if (intent == null || intent.getAction() == null) return false;
        List<Uri> uris = new ArrayList<>();
        switch (intent.getAction()) {
            case Intent.ACTION_VIEW:
                uris.add(intent.getData());
                break;
            case Intent.ACTION_SEND:
                uris.add(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class));
                break;
            case Intent.ACTION_SEND_MULTIPLE:
                List<Uri> many = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
                if (many != null) uris.addAll(many);
                break;
        }
        boolean any = false;
        synchronized (opened) {
            for (Uri uri : uris) {
                if (uri != null && ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) any |= opened.add(uri);
            }
        }
        return any;
    }

    /** Copies the files into the cache, where the web view can read them. */
    @PluginMethod
    public void takeOpenedFiles(PluginCall call) {
        List<Uri> uris;
        synchronized (opened) {
            uris = new ArrayList<>(opened);
            opened.clear();
        }
        JSArray files = new JSArray();
        File dir = new File(getContext().getCacheDir(), "opened");
        if (!uris.isEmpty()) clear(dir);
        dir.mkdirs();
        try {
            for (int i = 0; i < uris.size(); i++) {
                File copy = new File(dir, System.currentTimeMillis() + "-" + i);
                try (
                    InputStream in = getContext().getContentResolver().openInputStream(uris.get(i));
                    OutputStream out = new FileOutputStream(copy)
                ) {
                    if (in == null) throw new IOException("The file is not available");
                    byte[] buffer = new byte[64 * 1024];
                    for (int n; (n = in.read(buffer)) > 0;) {
                        if (dir.getUsableSpace() < KEEP_FREE_BYTES) throw new IOException("Not enough storage");
                        out.write(buffer, 0, n);
                    }
                }
                JSObject file = new JSObject();
                file.put("name", nameOf(uris.get(i)));
                file.put("url", Uri.fromFile(copy).toString());
                files.put(file);
            }
            JSObject result = new JSObject();
            result.put("files", files);
            call.resolve(result);
        } catch (IOException | SecurityException e) {
            clear(dir);
            call.reject("Could not open that file", e);
        }
    }

    private static void clear(File dir) {
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) f.delete();
    }

    private String nameOf(Uri uri) {
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (RuntimeException ignored) {
            // Some apps do not answer name queries.
        }
        String last = uri.getLastPathSegment();
        return last == null ? "route" : last;
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        String name = call.getString("name", "peakview.png");
        String data = call.getString("data");
        if (data == null) {
            call.reject("No image");
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/PeakView");
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            call.reject("Could not save to Pictures");
            return;
        }
        try (OutputStream out = resolver.openOutputStream(uri)) {
            if (out == null) throw new IOException("No output");
            out.write(Base64.decode(data, Base64.DEFAULT));
        } catch (IOException e) {
            resolver.delete(uri, null, null);
            call.reject("Could not save to Pictures", e);
            return;
        }
        values.clear();
        values.put(MediaStore.Images.Media.IS_PENDING, 0);
        resolver.update(uri, values, null, null);
        JSObject result = new JSObject();
        result.put("uri", uri.toString());
        call.resolve(result);
    }

    @PluginMethod
    public void shareImage(PluginCall call) {
        Intent send = new Intent(Intent.ACTION_SEND)
            .setType("image/png")
            .putExtra(Intent.EXTRA_STREAM, Uri.parse(call.getString("uri")))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        getActivity().startActivity(Intent.createChooser(send, null));
        call.resolve();
    }
}
