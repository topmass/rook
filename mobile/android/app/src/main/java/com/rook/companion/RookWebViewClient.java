package com.rook.companion;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class RookWebViewClient extends BridgeWebViewClient {
    private static final String MEDIA = "/native-media";
    private static final Pattern REVISION = Pattern.compile("(?:^|&)__rook_revision=([0-9]+)$");
    private final Bridge bridge;
    private final RookLink link;
    private final RookShare share;

    RookWebViewClient(Bridge bridge, RookLink link, RookShare share) {
        super(bridge);
        this.bridge = bridge;
        this.link = link;
        this.share = share;
    }

    private static boolean local(Uri url) {
        return "https".equals(url.getScheme()) && "localhost".equals(url.getHost())
            && (url.getPort() < 0 || url.getPort() == 443) && url.getUserInfo() == null;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!local(url)) {
            // The shell only reads local assets. External links open in the system browser.
            return "https".equals(url.getScheme()) || "http".equals(url.getScheme()) ? error(403) : null;
        }
        if (!"GET".equals(request.getMethod())) return error(405);
        String path = url.getPath();
        if (path == null) return error(404);
        if (path.startsWith(MEDIA + "/")) {
            if (document(request)) return error(403);
            if (request.getRequestHeaders().keySet().stream().anyMatch("Range"::equalsIgnoreCase)) return error(416);
            String media = url.getEncodedPath().substring(MEDIA.length());
            if (!RookLink.SPEECH.matcher(media).matches()) return error(404);
            String query = url.getEncodedQuery();
            Matcher revision = REVISION.matcher(query == null ? "" : query);
            if (!revision.find()) return error(403);
            try {
                String forwarded = query.substring(0, revision.start());
                return link.media(media + (forwarded.isEmpty() ? "" : "?" + forwarded),
                    Integer.parseInt(revision.group(1)));
            } catch (NumberFormatException e) {
                return error(403);
            }
        }
        if (path.startsWith(Bridge.CAPACITOR_FILE_START + "/")) {
            if (document(request)) return error(403);
            File file = new File(path.substring(Bridge.CAPACITOR_FILE_START.length()));
            return share.isSharedFile(file) ? super.shouldInterceptRequest(view, request) : error(404);
        }
        if (path.startsWith("/_capacitor_") || path.contains("..") || path.endsWith(".py") || path.equals("/sw.js")) {
            return error(404);
        }
        String asset = path.equals("/") ? "index.html" : path.substring(1);
        try (InputStream ignored = bridge.getContext().getAssets().open("public/" + asset)) {
            return super.shouldInterceptRequest(view, request);
        } catch (IOException e) {
            return error(404);
        }
    }

    private static boolean document(WebResourceRequest request) {
        if (request.isForMainFrame()) return true;
        return request.getRequestHeaders().entrySet().stream().anyMatch(header ->
            header.getKey().equalsIgnoreCase("Upgrade-Insecure-Requests")
                || header.getKey().equalsIgnoreCase("Sec-Fetch-Dest")
                    && (header.getValue().equals("iframe") || header.getValue().equals("document")));
    }

    static WebResourceResponse error(int status) {
        return new WebResourceResponse("application/json", "UTF-8", status, "Rook request failed",
            Collections.singletonMap("Cache-Control", "no-store"),
            new ByteArrayInputStream("{\"ok\":false,\"error\":\"Rook request failed.\"}".getBytes(StandardCharsets.UTF_8)));
    }
}
