package com.rook.companion;

import android.Manifest;
import android.app.KeyguardManager;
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
import androidx.core.app.NotificationManagerCompat;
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
    private static final String UPDATES = "rook-updates";
    private static final int UPDATE = 2;
    static final String OPEN_UPDATE = "com.rook.companion.OPEN_UPDATE";
    private static volatile boolean enabled;
    private static volatile boolean visible;
    private static String state = "Connected to Rook";
    private static int flights;

    @CapacitorPlugin(name = "RookBackground", permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    })
    public static final class Controls extends Plugin {
        @PluginMethod
        public void get(PluginCall call) {
            boolean allowed = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
            call.resolve(new JSObject().put("enabled", enabled && allowed));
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

        @Override
        protected void handleOnResume() {
            visible = true;
            NotificationManager manager = getContext().getSystemService(NotificationManager.class);
            for (android.service.notification.StatusBarNotification shown : manager.getActiveNotifications()) {
                if (shown.getId() == UPDATE) manager.cancel(shown.getTag(), UPDATE);
            }
        }

        @Override
        protected void handleOnPause() {
            visible = false;
        }

        @Override
        protected void handleOnNewIntent(Intent intent) {
            if (!OPEN_UPDATE.equals(intent.getAction())) return;
            String turn = intent.getStringExtra("turn");
            // The Bridge sends the launch Intent again when an Activity is recreated.
            if (getActivity().getIntent() == intent) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));
            notifyListeners("open", new JSObject().put("turn", turn == null ? "" : turn), true);
        }

        private void enable() {
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel updates = new NotificationChannel(UPDATES, "Rook updates", NotificationManager.IMPORTANCE_HIGH);
                updates.enableVibration(true);
                getContext().getSystemService(NotificationManager.class).createNotificationChannel(updates);
            }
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
                        state = "Rook is working";
                        break;
                    }
                }
            }
            update(context);
        } catch (org.json.JSONException ignored) { }
    }

    static synchronized void event(Context context, JSObject event) {
        String type = event.optString("type");
        if (!type.equals("request") && !type.equals("presence") && !type.equals("notice") && !type.equals("card")) return;
        try {
            JSONObject body = new JSONObject(event.optString("data"));
            if (type.equals("card") && body.optString("state").equals("resolved")) {
                context.getSystemService(NotificationManager.class).cancel(body.optString("id"), UPDATE);
                return;
            }
            if (body.optString("route").equals("phone")) alert(context, type, body);
            if (type.equals("notice") || type.equals("card")) return;
            if (type.equals("request")) {
                state = active(body.optString("state")) ? "Rook is working" : "Connected to Rook";
            } else {
                JSONObject overlay = body.optJSONObject("overlay");
                if (overlay != null) count(overlay.optJSONArray("flights"));
            }
            update(context);
        } catch (org.json.JSONException ignored) { }
    }

    // Only the stored card has a notification. Its live copy can contain private tool input.
    private static void alert(Context context, String type, JSONObject body) {
        if (!enabled || !NotificationManagerCompat.from(context).areNotificationsEnabled()) return;
        if (visible && !context.getSystemService(KeyguardManager.class).isKeyguardLocked()) return;
        boolean card = type.equals("card");
        JSONObject update = body.optJSONObject("notification");
        String title = update == null ? "Rook" : update.optString("headline", "Rook");
        String text;
        if (update != null) {
            text = update.optString("summary");
        } else { // Older hosts send the answer without a notification preview.
            if (card || type.equals("request") && !body.optString("state").equals("answered")) return;
            text = type.equals("request") ? body.optString("answer") : body.optString("text", body.optString("summary"));
            text = text.trim().split("\\n\\s*\\n", 2)[0].trim();
        }
        if (text.isEmpty() || text.matches("(?i)PASS[.!]?")) return;
        String turn = body.optString("turn");
        Intent intent = new Intent(context, MainActivity.class).setAction(OPEN_UPDATE).putExtra("turn", turn)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(context, turn.hashCode(), intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification note = new NotificationCompat.Builder(context, UPDATES).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title).setContentText(text).setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open).setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_HIGH)
            .setSilent(RookAudio.speaking).setOnlyAlertOnce(true).setGroup(card ? null : UPDATES)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).build();
        // The stack opens the newest update. A question expires separately when its card closes.
        Notification summary = new NotificationCompat.Builder(context, UPDATES).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title).setContentText(text).setContentIntent(open).setAutoCancel(true)
            .setGroup(UPDATES).setGroupSummary(true).setSilent(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE).build();
        try {
            if (card) {
                NotificationManagerCompat.from(context).notify(body.optString("id"), UPDATE, note);
                return;
            }
            NotificationManagerCompat.from(context).notify(turn.isEmpty() ? "notice" : turn, UPDATE, note);
            NotificationManagerCompat.from(context).notify("summary", UPDATE, summary);
        } catch (SecurityException ignored) { /* The owner took the notification permission away. */ }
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
