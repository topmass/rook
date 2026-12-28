package com.rook.companion;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name = "RookShare")
public final class RookShare extends Plugin {
    private static final ExecutorService COPIER = Executors.newSingleThreadExecutor();
    private File queue;

    @Override
    public void load() {
        queue = new File(getContext().getFilesDir(), "rook-share");
        queue.mkdirs();
        COPIER.execute(() -> {
            File[] entries = queue.listFiles(File::isDirectory);
            if (entries == null) return;
            for (File entry : entries) {
                if (!new File(entry, "delivery.json").isFile()) remove(entry);
            }
        });
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        String action = intent.getAction();
        boolean share = Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
        boolean link = Intent.ACTION_VIEW.equals(action) && intent.getData() != null
            && "rook".equals(intent.getData().getScheme());
        if (!share && !link) return;
        Intent delivery = new Intent(intent);
        // The Bridge sends the launch Intent again when an Activity is recreated.
        if (getActivity().getIntent() == intent) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
        COPIER.execute(() -> receive(delivery, link));
    }

    private void receive(Intent intent, boolean link) {
        String id = UUID.randomUUID().toString();
        File entry = new File(queue, id);
        if (!entry.mkdir()) return;
        try {
            LinkedHashSet<Uri> streams = new LinkedHashSet<>();
            ClipData clip = intent.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) streams.add(clip.getItemAt(i).getUri());
            }
            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                var extra = intent.<Uri>getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (extra != null) streams.addAll(extra);
            } else {
                streams.add(intent.<Uri>getParcelableExtra(Intent.EXTRA_STREAM));
            }
            JSArray files = new JSArray();
            for (Uri uri : streams) {
                if (uri == null || !"content".equals(uri.getScheme())) continue;
                files.put(copy(uri, new File(entry, Integer.toString(files.length()))));
            }
            CharSequence shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (shared == null && clip != null && clip.getItemCount() != 0) shared = clip.getItemAt(0).getText();
            String text = shared == null ? "" : shared.toString();
            String url = link ? intent.getDataString() : (text.matches("(?i)^https?://\\S+$") ? text : "");
            if (text.equals(url)) text = "";
            if (files.length() == 0 && text.isEmpty() && url.isEmpty()) throw new IOException("Empty share.");
            JSObject payload = new JSObject().put("id", id).put("text", text).put("url", url).put("files", files);
            File pending = new File(entry, "pending.json");
            try (FileOutputStream output = new FileOutputStream(pending)) {
                output.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (!pending.renameTo(new File(entry, "delivery.json"))) throw new IOException("Could not queue share.");
            notifyListeners("queued", new JSObject());
        } catch (Exception error) {
            remove(entry);
            notifyListeners("shareError", new JSObject().put("message", "Could not read the shared item."), true);
        }
    }

    private JSObject copy(Uri uri, File file) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        String mime = resolver.getType(uri);
        if (mime == null) mime = "application/octet-stream";
        String name = "image";
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) name = cursor.getString(0);
        } catch (RuntimeException ignored) {
            // Some providers supply only the content stream.
        }
        try (InputStream input = resolver.openInputStream(uri); FileOutputStream output = new FileOutputStream(file)) {
            if (input == null) throw new IOException("Shared file is missing.");
            byte[] buffer = new byte[64 * 1024];
            for (int count; (count = input.read(buffer)) != -1;) output.write(buffer, 0, count);
        }
        return new JSObject().put("path", file.getAbsolutePath()).put("name", name).put("type", mime);
    }

    @PluginMethod
    public void pending(PluginCall call) {
        COPIER.execute(() -> {
            JSArray items = new JSArray();
            File[] entries = queue.listFiles(File::isDirectory);
            try {
                if (entries != null) {
                    Arrays.sort(entries, Comparator.comparingLong(File::lastModified).thenComparing(File::getName));
                    for (File entry : entries) {
                        File delivery = new File(entry, "delivery.json");
                        if (!delivery.isFile()) continue;
                        try (FileInputStream input = new FileInputStream(delivery)) {
                            byte[] data = new byte[(int) delivery.length()];
                            new java.io.DataInputStream(input).readFully(data);
                            items.put(new JSONObject(new String(data, StandardCharsets.UTF_8)));
                        }
                    }
                }
                call.resolve(new JSObject().put("items", items));
            } catch (Exception e) {
                call.reject("Could not read the Rook share queue.");
            }
        });
    }

    @PluginMethod
    public void ack(PluginCall call) {
        String id = call.getString("id", "");
        COPIER.execute(() -> {
            if (!id.matches("[0-9a-f-]{36}")) {
                call.reject("Invalid Rook share ID.");
                return;
            }
            File entry = new File(queue, id);
            File delivery = new File(entry, "delivery.json");
            if (delivery.exists() && !delivery.delete()) {
                call.reject("Could not acknowledge the Rook share.");
                return;
            }
            remove(entry);
            call.resolve();
        });
    }

    boolean isSharedFile(File file) {
        try {
            File canonical = file.getCanonicalFile();
            File entry = canonical.getParentFile();
            return entry != null && queue.getCanonicalFile().equals(entry.getParentFile())
                && new File(entry, "delivery.json").isFile()
                && canonical.getName().matches("[0-9]+") && canonical.isFile();
        } catch (IOException e) {
            return false;
        }
    }

    private static void remove(File entry) {
        File[] files = entry.listFiles();
        if (files != null) for (File file : files) file.delete();
        entry.delete();
    }
}
