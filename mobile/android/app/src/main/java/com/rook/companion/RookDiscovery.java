package com.rook.companion;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;

@CapacitorPlugin(name = "RookDiscovery")
public final class RookDiscovery extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, NsdServiceInfo> found = new HashMap<>();
    private final ArrayDeque<NsdServiceInfo> pending = new ArrayDeque<>();
    private NsdManager manager;
    private Browser browser;
    private boolean resolving;

    @Override
    public void load() {
        manager = (NsdManager) getContext().getSystemService(Context.NSD_SERVICE);
    }

    @PluginMethod
    public void start(PluginCall call) {
        main.post(() -> {
            if (browser == null && manager != null) {
                browser = new Browser();
                try {
                    manager.discoverServices("_rook._tcp.", NsdManager.PROTOCOL_DNS_SD, browser);
                } catch (RuntimeException e) {
                    browser = null;
                    call.reject("Could not start Rook discovery.");
                    return;
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(this::stop);
        call.resolve();
    }

    private void stop() {
        if (browser == null) return;
        Browser old = browser;
        browser = null;
        found.clear();
        pending.clear();
        try { manager.stopServiceDiscovery(old); } catch (IllegalArgumentException ignored) { }
    }

    private final class Browser implements NsdManager.DiscoveryListener {
        @Override public void onDiscoveryStarted(String type) { }
        @Override public void onDiscoveryStopped(String type) { }
        @Override public void onStartDiscoveryFailed(String type, int code) {
            main.post(() -> { if (browser == this) stop(); });
        }
        @Override public void onStopDiscoveryFailed(String type, int code) { }
        @Override public void onServiceFound(NsdServiceInfo service) {
            main.post(() -> {
                if (browser != this) return;
                found.put(service.getServiceName(), service);
                pending.add(service);
                resolve();
            });
        }
        @Override public void onServiceLost(NsdServiceInfo service) {
            main.post(() -> {
                if (browser != this) return;
                found.remove(service.getServiceName());
                notifyListeners("service", new JSObject().put("id", service.getServiceName()).put("lost", true));
            });
        }
    }

    @SuppressWarnings("deprecation")
    private void resolve() {
        if (resolving || browser == null) return;
        NsdServiceInfo next;
        do {
            next = pending.poll();
        } while (next != null && found.get(next.getServiceName()) != next);
        if (next == null) return;

        Browser owner = browser;
        NsdServiceInfo requested = next;
        resolving = true;
        try {
            manager.resolveService(requested, new NsdManager.ResolveListener() {
                @Override public void onResolveFailed(NsdServiceInfo service, int code) {
                    main.post(() -> finish(null));
                }

                @Override public void onServiceResolved(NsdServiceInfo service) {
                    main.post(() -> finish(service));
                }

                private void finish(NsdServiceInfo service) {
                    resolving = false;
                    if (service != null && browser == owner && found.get(requested.getServiceName()) == requested) {
                        publish(service);
                    }
                    resolve();
                }
            });
        } catch (RuntimeException e) {
            resolving = false;
        }
    }

    @SuppressWarnings("deprecation")
    private void publish(NsdServiceInfo service) {
        InetAddress address = service.getHost();
        if (address == null || address.isLinkLocalAddress() && address.getHostAddress().contains(":")) return;
        byte[] value = service.getAttributes().get("scheme");
        String scheme = value != null && "http".equals(new String(value, StandardCharsets.US_ASCII))
            ? "http" : "https";
        String host = address.getHostAddress();
        if (host.contains(":")) host = "[" + host + "]";
        notifyListeners("service", new JSObject().put("id", service.getServiceName())
            .put("name", service.getServiceName()).put("url", scheme + "://" + host + ":" + service.getPort())
            .put("secure", scheme.equals("https")));
    }

    @Override
    protected void handleOnDestroy() {
        main.post(this::stop);
    }
}
