package com.rook.companion;

import android.util.Base64;
import android.webkit.WebResourceResponse;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import okhttp3.Call;
import okhttp3.CookieJar;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.BufferedSink;
import org.json.JSONObject;

@CapacitorPlugin(name = "RookLink")
public final class RookLink extends Plugin {
    private static final Pattern READ = Pattern.compile("/(?:snapshot|work|mailbox|center/(?:flights|mailbox|prs|work)|themes/[a-z0-9_-]+/manifest\\.json)");
    private static final Pattern WRITE = Pattern.compile("/(?:pair|command|audio|image|center/mailbox/action)");
    static final Pattern SPEECH = Pattern.compile("/speech/(?:turn/)?[A-Za-z0-9_-]+");
    private static final Pattern UPLOAD = Pattern.compile("/(?:audio|image)");
    private static final Pattern REQUEST_ID = Pattern.compile("[A-Za-z0-9-]+");
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]+");
    private static final int CHUNK_BYTES = 64 * 1024;

    private final OkHttpClient system = new OkHttpClient.Builder()
        .protocols(Arrays.asList(Protocol.HTTP_1_1)).cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(45, TimeUnit.SECONDS).build();
    private final ExecutorService io = Executors.newCachedThreadPool();
    private final Map<String, Transfer> transfers = new HashMap<>();
    private final RookEvents events = new RookEvents(this::emitEvent);
    private RookProfiles profiles;
    private File spool;
    private int revision;
    private boolean destroyed;

    private static final class Transfer {
        final RookProfiles.Profile profile;
        final File file;
        long bytes;
        Call operation;
        InputStream reader;

        Transfer(RookProfiles.Profile profile, File file) {
            this.profile = profile;
            this.file = file;
        }

        void close() {
            if (operation != null) operation.cancel();
            if (reader != null) {
                try { reader.close(); } catch (IOException ignored) { }
            }
            if (file != null) file.delete();
        }
    }

    @Override
    public void load() {
        profiles = new RookProfiles(getContext());
        spool = new File(getContext().getCacheDir(), "rook-upload");
        spool.mkdirs();
        File[] abandoned = spool.listFiles();
        if (abandoned != null) {
            for (File file : abandoned) {
                if (file.getName().startsWith("upload-") || file.getName().startsWith("clip-")) file.delete();
            }
        }
    }

    private static Object profileJson(RookProfiles.Profile profile) {
        return profile == null ? JSONObject.NULL : profile.json();
    }

    private JSObject state() {
        return new JSObject().put("profile", profileJson(profiles.active())).put("revision", revision);
    }

    @PluginMethod
    public synchronized void active(PluginCall call) {
        call.resolve(state());
    }

    @PluginMethod
    public synchronized void hosts(PluginCall call) {
        call.resolve(new JSObject().put("hosts", profiles.list()));
    }

    @PluginMethod
    public void addHost(PluginCall call) {
        io.execute(() -> {
            try {
                HttpUrl url = RookProfiles.origin(call.getString("url", ""));
                String pem = RookProfiles.enroll(system, url, call.getObject("trust"));
                synchronized (this) {
                    if (destroyed) throw new IOException("The Rook shell closed.");
                    RookProfiles.Profile previous = profiles.active();
                    RookProfiles.Profile profile = profiles.add(url, pem);
                    if (previous != profiles.active()) invalidate();
                    call.resolve(profile.json());
                }
            } catch (IllegalArgumentException e) {
                call.reject(e.getMessage());
            } catch (Exception e) {
                call.reject("Could not verify or save the Rook host.");
            }
        });
    }

    @PluginMethod
    public synchronized void selectHost(PluginCall call) {
        try {
            if (profiles.select(call.getString("id", ""))) invalidate();
            call.resolve(state());
        } catch (IOException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public synchronized void forgetHost(PluginCall call) {
        try {
            RookProfiles.Profile previous = profiles.active();
            boolean removed = profiles.forget(call.getString("id", ""));
            if (previous != profiles.active()) invalidate();
            call.resolve(state().put("removed", removed));
        } catch (IOException e) {
            call.reject(e.getMessage());
        }
    }

    private void invalidate() {
        revision++;
        cancelAll();
        RookBackground.reset(getContext());
        notifyListeners("hostChange", state());
    }

    private void cancelAll() {
        events.stop(null);
        for (Transfer transfer : transfers.values()) transfer.close();
        transfers.clear();
    }

    private RookProfiles.Profile profile(PluginCall call) throws IOException {
        requireRevision(call.getInt("revision", -1));
        return profiles.active();
    }

    private void requireRevision(int expected) throws IOException {
        if (destroyed || expected != revision) throw new IOException("The active Rook host changed.");
    }

    private static URI route(String value, Pattern paths) throws IOException {
        URI uri;
        try {
            uri = URI.create(value);
        } catch (IllegalArgumentException e) {
            throw new IOException("Invalid Rook route.");
        }
        if (uri.isAbsolute() || uri.getRawAuthority() != null || uri.getRawFragment() != null
                || uri.getRawPath() == null || !paths.matcher(uri.getRawPath()).matches()) {
            throw new IOException("Unknown Rook route.");
        }
        return uri;
    }

    private static String id(PluginCall call) throws IOException {
        String id = call.getString("id", "");
        if (!REQUEST_ID.matcher(id).matches()) throw new IOException("Invalid Rook request ID.");
        return id;
    }

    private Request.Builder request(RookProfiles.Profile profile, URI route) throws Exception {
        HttpUrl url = profile.url().resolve(route.toASCIIString());
        Request.Builder request = new Request.Builder().url(url)
            .header("Origin", profile.origin()).header("Accept-Encoding", "identity");
        // OkHttp derives Host from the same URL. Pairing never sends a previous token.
        if (!route.getRawPath().equals("/pair")) {
            String cookie = profiles.cookie(profile);
            if (!cookie.isEmpty()) request.header("Cookie", "rook_device=" + cookie);
        }
        return request;
    }

    @PluginMethod
    public synchronized void beginUpload(PluginCall call) {
        try {
            RookProfiles.Profile profile = profile(call);
            String id = id(call);
            route(call.getString("path", ""), UPLOAD);
            if (profile == null || transfers.containsKey(id)) throw new IOException("The upload has no active host.");
            transfers.put(id, new Transfer(profile, File.createTempFile("upload-", ".part", spool)));
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not start the Rook upload.");
        }
    }

    @PluginMethod
    public synchronized void appendUpload(PluginCall call) {
        String id = call.getString("id", "");
        try {
            RookProfiles.Profile profile = profile(call);
            Transfer transfer = transfers.get(id);
            long offset = call.getData().optLong("offset", -1);
            if (transfer == null || transfer.profile != profile || transfer.file == null
                    || transfer.operation != null || transfer.bytes != offset) {
                throw new IOException("The upload chunk is out of order.");
            }
            byte[] bytes = Base64.decode(call.getString("data", ""), Base64.NO_WRAP);
            if (bytes.length == 0 || bytes.length > CHUNK_BYTES) throw new IOException("Invalid upload chunk.");
            try (FileOutputStream output = new FileOutputStream(transfer.file, true)) { output.write(bytes); }
            transfer.bytes += bytes.length;
            call.resolve(new JSObject().put("bytes", transfer.bytes));
        } catch (Exception e) {
            cancelTransfer(id);
            call.reject("Could not write the Rook upload chunk.");
        }
    }

    @PluginMethod
    public synchronized void cancel(PluginCall call) {
        cancelTransfer(call.getString("id", ""));
        call.resolve();
    }

    private void cancelTransfer(String id) {
        Transfer transfer = transfers.remove(id);
        if (transfer != null) transfer.close();
    }

    @PluginMethod
    public synchronized void request(PluginCall call) {
        String id = call.getString("id", "");
        try {
            RookProfiles.Profile profile = profile(call);
            id(call);
            String method = call.getString("method", "");
            if (!method.equals("GET") && !method.equals("POST")) throw new IOException("Unknown Rook request method.");
            URI path = route(call.getString("path", ""), method.equals("GET") ? READ : WRITE);
            if (profile == null) {
                call.resolve(jsonError(401, "Select a Rook host first."));
                return;
            }

            Transfer part = transfers.get(id);
            boolean upload = UPLOAD.matcher(path.getRawPath()).matches();
            if (upload && (part == null || part.profile != profile || part.file == null
                    || part.operation != null || part.bytes != call.getData().optLong("bytes", -1)
                    || part.file.length() != part.bytes)) {
                throw new IOException("The Rook upload is incomplete.");
            }
            if (!upload && part != null) throw new IOException("This Rook request is already running.");
            final Transfer transfer = upload ? part : new Transfer(profile, null);
            JSObject headers = call.getObject("headers", new JSObject());
            Request.Builder builder = request(profile, path);
            for (String header : Arrays.asList("Accept", "Content-Type", "X-Rook-Command", "X-Rook-Images", "X-Rook-Image-Label")) {
                String value = headers.optString(header.toLowerCase(java.util.Locale.ROOT));
                if (!value.isEmpty()) builder.header(header, value);
            }
            if (method.equals("POST")) {
                String contentType = headers.optString("content-type");
                MediaType mime = MediaType.parse(contentType);
                if (upload && (mime == null || mime.type().equals("multipart"))) {
                    throw new IOException("Send the recording or image as raw bytes.");
                }
                RequestBody body = upload ? RequestBody.create(transfer.file, mime)
                    : RequestBody.create(call.getString("body", "").getBytes(StandardCharsets.UTF_8), mime);
                builder.post(new RequestBody() {
                    @Override public MediaType contentType() { return body.contentType(); }
                    @Override public long contentLength() throws IOException { return body.contentLength(); }
                    @Override public boolean isOneShot() { return true; }
                    @Override public void writeTo(BufferedSink sink) throws IOException { body.writeTo(sink); }
                });
            }
            transfer.operation = profiles.client(system, profile).newCall(builder.build());
            transfers.put(id, transfer);
            io.execute(() -> respond(call, id, path, transfer));
        } catch (Exception e) {
            cancelTransfer(id);
            call.reject("Could not prepare the Rook request.");
        }
    }

    private void respond(PluginCall call, String id, URI path, Transfer transfer) {
        try (Response response = transfer.operation.execute()) {
            String mime = response.header("Content-Type", "");
            if (response.isRedirect() || mime.toLowerCase(java.util.Locale.ROOT).startsWith("text/html")) {
                throw new IOException("The host returned a redirect or an HTML page.");
            }
            String body = response.body() == null ? "" : response.body().string();
            synchronized (this) {
                if (transfers.get(id) != transfer) throw new IOException("The Rook request was cancelled.");
                if (path.getRawPath().equals("/pair") && response.isSuccessful()) {
                    String token = "";
                    for (String cookie : response.headers("Set-Cookie")) {
                        if (cookie.startsWith("rook_device=")) token = cookie.split(";", 2)[0].substring(12);
                    }
                    if (!TOKEN.matcher(token).matches()) throw new IOException("The pairing cookie is missing.");
                    profiles.saveCookie(transfer.profile, token);
                }
                if (path.getRawPath().equals("/snapshot") && response.isSuccessful()) {
                    RookBackground.snapshot(getContext(), body);
                }
                JSObject headers = new JSObject();
                for (String name : Arrays.asList("Content-Type", "Retry-After", "Allow")) {
                    String value = response.header(name);
                    if (value != null) headers.put(name, value);
                }
                call.resolve(new JSObject().put("status", response.code()).put("headers", headers).put("body", body));
            }
        } catch (Exception e) {
            call.reject("The Rook request did not complete.");
        } finally {
            synchronized (this) {
                if (transfers.get(id) == transfer) cancelTransfer(id);
            }
        }
    }

    private static JSObject jsonError(int status, String error) {
        return new JSObject().put("status", status).put("headers", new JSObject().put("Content-Type", "application/json"))
            .put("body", new JSObject().put("ok", false).put("error", error).toString());
    }

    WebResourceResponse media(String rawPath, int expected) {
        String id = java.util.UUID.randomUUID().toString();
        Transfer transfer;
        try {
            URI path = route(rawPath, SPEECH);
            synchronized (this) {
                requireRevision(expected);
                RookProfiles.Profile profile = profiles.active();
                if (profile == null) return RookWebViewClient.error(401);
                Call operation = profiles.client(system, profile).newCall(request(profile, path).build());
                transfer = new Transfer(profile, File.createTempFile("clip-", ".part", spool));
                transfer.operation = operation;
                transfers.put(id, transfer);
            }
            MediaType mime;
            try (Response response = transfer.operation.execute()) {
                ResponseBody body = response.body();
                mime = body == null ? null : body.contentType();
                int status = response.code();
                if (status != 200 || mime == null || !mime.type().equals("audio") || body.contentLength() < 0) {
                    synchronized (this) { cancelTransfer(id); }
                    return RookWebViewClient.error(status >= 400 && status < 600 ? status : 502);
                }
                // WebView derives Content-Length from available() on the clip file.
                FileOutputStream spoolFile;
                synchronized (this) {
                    requireRevision(expected);
                    spoolFile = new FileOutputStream(transfer.file);
                }
                try (FileOutputStream output = spoolFile; InputStream input = body.byteStream()) {
                    byte[] buffer = new byte[64 * 1024];
                    for (int count; (count = input.read(buffer)) != -1;) output.write(buffer, 0, count);
                }
                if (transfer.file.length() != body.contentLength()) throw new IOException("Incomplete Rook clip.");
            }
            InputStream clip;
            synchronized (this) {
                requireRevision(expected);
                transfer.reader = new FileInputStream(transfer.file);
                clip = new FilterInputStream(transfer.reader) {
                    @Override public void close() {
                        synchronized (RookLink.this) { cancelTransfer(id); }
                    }
                };
            }
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", "no-store");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(mime.type() + "/" + mime.subtype(), null, 200, "OK", headers, clip);
        } catch (Exception e) {
            synchronized (this) { cancelTransfer(id); }
            return RookWebViewClient.error(502);
        }
    }

    @PluginMethod
    public synchronized void openEvents(PluginCall call) {
        try {
            RookProfiles.Profile profile = profile(call);
            if (profile == null) throw new IOException("Select a Rook host first.");
            URI route = route(call.getString("path", ""), RookEvents.PATH);
            Request request = request(profile, route).header("Accept", "text/event-stream").build();
            events.start(id(call), profiles.client(system, profile), request);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open the Rook event stream.");
        }
    }

    @PluginMethod
    public void closeEvents(PluginCall call) {
        events.stop(call.getString("id", ""));
        call.resolve();
    }

    @PluginMethod
    public void wakeEvents(PluginCall call) {
        events.wake();
        call.resolve();
    }

    private void emitEvent(JSObject event) {
        RookBackground.event(getContext(), event);
        notifyListeners("stream", event);
    }

    @Override
    protected synchronized void handleOnDestroy() {
        destroyed = true;
        cancelAll();
        io.shutdown();
    }
}
