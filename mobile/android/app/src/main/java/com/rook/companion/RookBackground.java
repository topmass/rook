package com.rook.companion;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import org.json.JSONArray;
import org.json.JSONObject;

public final class RookBackground extends Service {
    private static final String CHANNEL = "rook-activity";
    private static final int NOTIFICATION = 1;
    private static volatile boolean enabled;
    private static String state = "Connected to Rook";
    private static int flights;

    @CapacitorPlugin(name = "RookBackground", permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    })
    public static final class Controls extends Plugin {
        @PluginMethod
        public void get(PluginCall call) {
            call.resolve(new JSObject().put("enabled", enabled));
        }

        @PluginMethod
        public void set(PluginCall call) {
            if (!call.getBoolean("enabled", false)) {
                enabled = false;
                getContext().stopService(new Intent(getContext(), RookBackground.class));
            } else if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
                requestPermissionForAlias("notifications", call, "permissionChanged");
                return;
            } else {
                enable();
            }
            get(call);
        }

        @PermissionCallback
        private void permissionChanged(PluginCall call) {
            if (getPermissionState("notifications") == PermissionState.GRANTED) enable();
            get(call);
        }

        private void enable() {
            enabled = true;
            try {
                ContextCompat.startForegroundService(getContext(), new Intent(getContext(), RookBackground.class));
            } catch (RuntimeException e) {
                enabled = false;
            }
        }
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int id) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Rook activity", NotificationManager.IMPORTANCE_LOW);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
        startForeground(NOTIFICATION, notification(this));
        if (!enabled) stopSelf();
        return START_NOT_STICKY;
    }

    @Override
    public void onTimeout(int startId, int foregroundServiceType) {
        enabled = false;
        stopSelf();
    }

    @Override
    public void onDestroy() {
        enabled = false;
        super.onDestroy();
    }

    private static synchronized Notification notification(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        PendingIntent open = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        String count = flights == 1 ? "1 active flight" : flights + " active flights";
        return new NotificationCompat.Builder(context, CHANNEL).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Rook").setContentText(state + " · " + count).setContentIntent(open)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setOngoing(true).setOnlyAlertOnce(true).build();
    }

    static synchronized void reset(Context context) {
        state = "Choose a Rook host";
        flights = 0;
        update(context);
    }

    static synchronized void snapshot(Context context, String body) {
        try {
            JSONObject snapshot = new JSONObject(body);
            JSONObject presence = snapshot.optJSONObject("presence");
            flights = 0;
            if (presence != null) count(presence.optJSONArray("flights"));
            JSONArray requests = snapshot.optJSONArray("requests");
            state = "Connected to Rook";
            if (requests != null) {
                for (int i = requests.length() - 1; i >= 0; i--) {
                    JSONObject turn = requests.optJSONObject(i);
                    if (turn != null && active(turn.optString("state"))) {
                        state = turn.optString("text", "Rook is working");
                        break;
                    }
                }
            }
            update(context);
        } catch (org.json.JSONException ignored) { }
    }

    static synchronized void event(Context context, JSObject event) {
        String type = event.optString("type");
        if (!type.equals("request") && !type.equals("presence")) return;
        try {
            JSONObject body = new JSONObject(event.optString("data"));
            if (type.equals("request")) {
                state = active(body.optString("state")) ? body.optString("text", "Rook is working") : "Connected to Rook";
            } else {
                JSONObject overlay = body.optJSONObject("overlay");
                if (overlay != null) count(overlay.optJSONArray("flights"));
            }
            update(context);
        } catch (org.json.JSONException ignored) { }
    }

    private static boolean active(String state) {
        return state.equals("accepted") || state.equals("working") || state.equals("hearing");
    }

    private static void count(JSONArray rows) {
        if (rows == null) return;
        flights = 0;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row != null && !row.optString("state").equals("landed")) flights++;
        }
    }

    private static void update(Context context) {
        if (enabled) context.getSystemService(NotificationManager.class).notify(NOTIFICATION, notification(context));
    }
}
