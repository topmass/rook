package com.rook.companion;

import com.getcapacitor.JSObject;
import java.io.BufferedReader;
import java.io.IOException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import okhttp3.Call;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

final class RookEvents {
    static final Pattern PATH = Pattern.compile("/events");
    // A replacement waits for the previous call to exit, even across Activity recreation.
    private static final ScheduledExecutorService READER = Executors.newSingleThreadScheduledExecutor();
    private final Consumer<JSObject> listener;
    private Stream stream;
    volatile boolean hidden;

    private static final class Stream {
        final String id;
        final OkHttpClient client;
        final Request request;
        String cursor = "";
        long retry = 1000;
        long backoff;
        boolean opened;
        Call call;
        ScheduledFuture<?> pending;
        int alarm;

        Stream(String id, OkHttpClient client, Request request) {
            this.id = id;
            this.client = client;
            this.request = request;
        }
    }

    RookEvents(Consumer<JSObject> listener) {
        this.listener = listener;
    }

    synchronized void start(String id, OkHttpClient client, Request request) {
        stop(null);
        stream = new Stream(id, client, request);
        schedule(stream, 0);
    }

    synchronized void stop(String id) {
        if (stream == null || id != null && !stream.id.equals(id)) return;
        Stream old = stream;
        stream = null;
        if (old.pending != null) old.pending.cancel(false);
        if (old.call != null) old.call.cancel();
    }

    synchronized void wake() {
        if (stream != null && stream.pending != null && stream.pending.cancel(false)) schedule(stream, 0);
    }

    private void schedule(Stream current, long delay) {
        int alarm = ++current.alarm;
        current.pending = READER.schedule(() -> read(current, alarm), delay, TimeUnit.MILLISECONDS);
    }

    private void read(Stream current, int alarm) {
        Call call;
        synchronized (this) {
            if (stream != current || current.alarm != alarm) return;
            current.pending = null;
            Request.Builder request = current.request.newBuilder();
            if (!current.cursor.isEmpty()) request.header("Last-Event-ID", current.cursor);
            call = current.client.newCall(request.build());
            current.call = call;
        }
        boolean terminal = false;
        try (Response response = call.execute()) {
            terminal = response.code() == 401 || response.code() == 403;
            if (!response.isSuccessful() || response.body() == null
                    || !response.header("Content-Type", "").startsWith("text/event-stream")) {
                throw new IOException("Rook did not return an event stream.");
            }
            emit(current, "open", null, false);
            if (current.opened && !hidden) emit(current, "snapshot", "{}", false);
            current.opened = true;
            long openedAt = System.nanoTime();
            try (BufferedReader reader = new BufferedReader(response.body().charStream())) {
                readFrames(current, reader);
            } finally {
                if (System.nanoTime() - openedAt >= TimeUnit.SECONDS.toNanos(15)) current.backoff = 0;
            }
        } catch (IOException ignored) {
            // The native stream reconnects after a disconnect, including a read timeout.
        } finally {
            synchronized (this) {
                if (stream == current) {
                    current.call = null;
                    emit(current, "error", null, terminal);
                    if (terminal) stream = null;
                    else {
                        schedule(current, Math.max(current.retry, current.backoff));
                        current.backoff = Math.min(30000, Math.max(2000, current.backoff * 2));
                    }
                }
            }
        }
    }

    private void readFrames(Stream current, BufferedReader reader) throws IOException {
        String event = "message";
        String cursor = current.cursor;
        StringBuilder data = new StringBuilder();
        for (String line; (line = reader.readLine()) != null;) {
            if (line.isEmpty()) {
                current.cursor = cursor;
                if (data.length() > 0) {
                    data.setLength(data.length() - 1);
                    emit(current, event, data.toString(), false);
                    data.setLength(0);
                }
                event = "message";
                continue;
            }
            int colon = line.indexOf(':');
            String field = colon < 0 ? line : line.substring(0, colon);
            String value = colon < 0 ? "" : line.substring(colon + 1);
            if (value.startsWith(" ")) value = value.substring(1);
            switch (field) {
                case "event" -> event = value.isEmpty() ? "message" : value;
                case "data" -> data.append(value).append('\n');
                case "id" -> {
                    if (value.matches("[0-9]*")) cursor = value;
                }
                case "retry" -> {
                    if (value.matches("[0-9]+")) {
                        try { current.retry = Long.parseLong(value); }
                        catch (NumberFormatException ignored) { /* Keep the last valid interval. */ }
                    }
                }
                default -> { }
            }
        }
    }

    private synchronized void emit(Stream current, String event, String data, boolean terminal) {
        // The WebView reads a fresh snapshot and lists on return. Native alerts and speech stay live.
        if (hidden && (event.equals("presence") || event.equals("center") || event.equals("lists"))) return;
        if (stream == current) {
            listener.accept(new JSObject().put("id", current.id).put("type", event)
                .put("data", data).put("lastEventId", current.cursor).put("terminal", terminal));
        }
    }
}
