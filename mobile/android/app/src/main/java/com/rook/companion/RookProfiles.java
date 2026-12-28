package com.rook.companion;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONObject;

final class RookProfiles {
    record Profile(String id, HttpUrl url, String ca) {
        String origin() {
            String root = url.toString();
            return root.substring(0, root.length() - 1);
        }

        JSObject json() {
            return new JSObject().put("id", id).put("url", origin()).put("name", url.host());
        }
    }

    private static final String KEY_ALIAS = "rook-device-cookie";
    private final SharedPreferences prefs;
    private final Map<String, Profile> profiles = new LinkedHashMap<>();
    private final Map<Profile, OkHttpClient> pinnedClients = new LinkedHashMap<>();
    private String active;

    RookProfiles(Context context) {
        prefs = context.getSharedPreferences("rook-hosts", Context.MODE_PRIVATE);
        for (Map.Entry<String, ?> item : prefs.getAll().entrySet()) {
            if (!item.getKey().startsWith("profile:")) continue;
            try {
                JSONObject json = new JSONObject((String) item.getValue());
                String id = item.getKey().substring("profile:".length());
                profiles.put(id, new Profile(id, origin(json.getString("url")), json.optString("ca", "")));
            } catch (Exception ignored) {
                // An invalid saved profile cannot receive credentials.
            }
        }
        active = prefs.getString("active", "");
    }

    static HttpUrl origin(String value) {
        HttpUrl url = HttpUrl.get(value);
        if (!url.username().isEmpty() || !url.password().isEmpty() || !url.encodedPath().equals("/")
                || url.query() != null || url.fragment() != null || url.host().equals("localhost")) {
            throw new IllegalArgumentException("Enter a Rook server origin.");
        }
        boolean emulator = Build.HARDWARE.equals("ranchu") || Build.HARDWARE.equals("goldfish");
        if (!url.isHttps() && !(BuildConfig.DEBUG && emulator && url.host().equals("10.0.2.2"))) {
            throw new IllegalArgumentException("Rook needs a verified HTTPS server.");
        }
        return url;
    }

    private static boolean lanHost(String host) {
        if (host.endsWith(".local") || host.matches("f[cd][0-9a-f]{2}:.*") || host.startsWith("fe80:")) return true;
        if (!host.matches("[0-9]+(\\.[0-9]+){3}")) return false;
        String[] octets = host.split("\\.");
        int first = Integer.parseInt(octets[0]);
        int second = Integer.parseInt(octets[1]);
        return first == 10 || first == 172 && second >= 16 && second <= 31 || first == 192 && second == 168;
    }

    // The source uses system trust. An imported certificate needs the fingerprint shown by the desktop.
    static String enroll(OkHttpClient system, HttpUrl lan, JSObject trust) throws Exception {
        if (trust == null) return "";
        if (!lan.isHttps() || !lanHost(lan.host())) {
            throw new IllegalArgumentException("Only a private LAN host can use a Rook CA.");
        }
        String pem = trust.optString("pem");
        String source = trust.optString("source");
        String fingerprint = trust.optString("fingerprint").replace(":", "").trim();
        if (!source.isEmpty()) {
            HttpUrl url = origin(source);
            if (!url.isHttps() || !url.host().endsWith(".ts.net")) {
                throw new IllegalArgumentException("Use a verified Tailscale HTTPS origin for the CA.");
            }
            Request request = new Request.Builder().url(url.resolve("/cert/rook-ca.crt")).build();
            try (Response response = system.newCall(request).execute()) {
                if (!response.isSuccessful() || response.body() == null) {
                    throw new IOException("The verified server did not return a Rook CA.");
                }
                pem = response.body().string();
            }
        } else if (!fingerprint.matches("(?i)[a-f0-9]{64}")) {
            throw new IllegalArgumentException("Enter the CA SHA-256 fingerprint shown by the desktop.");
        }

        X509Certificate cert = certificate(pem);
        cert.checkValidity();
        if (cert.getBasicConstraints() < 0) throw new IllegalArgumentException("The certificate is not a CA.");
        if (!fingerprint.isEmpty()) {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
            StringBuilder expected = new StringBuilder();
            for (byte value : digest) expected.append(String.format(java.util.Locale.ROOT, "%02x", value & 0xff));
            if (!expected.toString().equalsIgnoreCase(fingerprint)) {
                throw new IllegalArgumentException("The CA fingerprint does not match the desktop.");
            }
        }
        OkHttpClient client = pinned(system, cert);
        // No pairing code or cookie is sent during enrollment.
        try (Response response = client.newCall(new Request.Builder().url(lan.resolve("/snapshot")).build()).execute()) {
            if (response.code() != 401 && !response.isSuccessful()) {
                throw new IOException("The LAN server did not answer the Rook probe.");
            }
        }
        return pem;
    }

    private static X509Certificate certificate(String pem) throws Exception {
        return (X509Certificate) CertificateFactory.getInstance("X.509")
            .generateCertificate(new ByteArrayInputStream(pem.getBytes(StandardCharsets.US_ASCII)));
    }

    private static OkHttpClient pinned(OkHttpClient system, X509Certificate cert) throws Exception {
        KeyStore anchors = KeyStore.getInstance(KeyStore.getDefaultType());
        anchors.load(null);
        anchors.setCertificateEntry("rook", cert);
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(anchors);
        X509TrustManager trust = (X509TrustManager) factory.getTrustManagers()[0];
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new X509TrustManager[] { trust }, null);
        return system.newBuilder().sslSocketFactory(tls.getSocketFactory(), trust).build();
    }

    synchronized OkHttpClient client(OkHttpClient system, Profile profile) throws Exception {
        if (profile.ca().isEmpty()) return system;
        if (!profile.url().isHttps() || !lanHost(profile.url().host())) throw new IOException("Invalid LAN profile.");
        OkHttpClient client = pinnedClients.get(profile);
        if (client == null) {
            client = pinned(system, certificate(profile.ca()));
            pinnedClients.put(profile, client);
        }
        return client;
    }

    Profile active() {
        return profiles.get(active);
    }

    JSArray list() {
        JSArray list = new JSArray();
        for (Profile profile : profiles.values()) list.put(profile.json());
        return list;
    }

    Profile add(HttpUrl url, String pem) throws IOException {
        for (Profile profile : profiles.values()) {
            if (!profile.url().equals(url)) continue;
            if (pem.isEmpty() || pem.equals(profile.ca())) return profile;
            // A new CA starts a new pairing for this origin.
            return save(new Profile(profile.id(), url, pem), true);
        }
        return save(new Profile(UUID.randomUUID().toString(), url, pem), false);
    }

    private Profile save(Profile profile, boolean resetCookie) throws IOException {
        JSObject json = new JSObject().put("url", profile.origin()).put("ca", profile.ca());
        SharedPreferences.Editor edit = prefs.edit().putString("profile:" + profile.id(), json.toString());
        if (resetCookie) edit.remove("cookie:" + profile.id());
        if (!edit.commit()) throw new IOException("Could not save the Rook host.");
        Profile previous = profiles.put(profile.id(), profile);
        synchronized (this) { pinnedClients.remove(previous); }
        return profile;
    }

    boolean select(String id) throws IOException {
        if (!profiles.containsKey(id)) throw new IOException("This Rook host is missing.");
        if (id.equals(active)) return false;
        if (!prefs.edit().putString("active", id).commit()) throw new IOException("Could not select the Rook host.");
        active = id;
        return true;
    }

    boolean forget(String id) throws IOException {
        if (!profiles.containsKey(id)) return false;
        SharedPreferences.Editor edit = prefs.edit().remove("profile:" + id).remove("cookie:" + id);
        if (id.equals(active)) edit.remove("active");
        if (!edit.commit()) throw new IOException("Could not forget the Rook host.");
        Profile previous = profiles.remove(id);
        synchronized (this) { pinnedClients.remove(previous); }
        if (id.equals(active)) active = "";
        return true;
    }

    private static synchronized SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        java.security.Key key = store.getKey(KEY_ALIAS, null);
        if (key instanceof SecretKey secret) return secret;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private static byte[] utf8(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] binding(Profile profile) {
        return utf8(profile.id() + "|" + profile.origin());
    }

    void saveCookie(Profile profile, String cookie) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        cipher.updateAAD(binding(profile));
        String encrypted = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + "."
            + Base64.encodeToString(cipher.doFinal(utf8(cookie)), Base64.NO_WRAP);
        if (!prefs.edit().putString("cookie:" + profile.id(), encrypted).commit()) {
            throw new IOException("Could not save the pairing.");
        }
    }

    String cookie(Profile profile) throws Exception {
        String saved = prefs.getString("cookie:" + profile.id(), "");
        if (saved.isEmpty()) return "";
        String[] fields = saved.split("\\.", 2);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(fields[0], Base64.NO_WRAP)));
        cipher.updateAAD(binding(profile));
        return new String(cipher.doFinal(Base64.decode(fields[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }
}
