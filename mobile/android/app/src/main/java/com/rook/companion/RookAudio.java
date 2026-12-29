package com.rook.companion;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "RookAudio")
public final class RookAudio extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable settle = this::release;
    private AudioManager audio;
    private AudioFocusRequest focus;
    private AudioManager.OnAudioFocusChangeListener listener;
    private String mode;
    static volatile boolean speaking;  // Read by RookBackground: an update's chime would duck Rook's own speech.
    private final AudioDeviceCallback devices = new AudioDeviceCallback() {
        @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) {
            for (AudioDeviceInfo device : removed) {
                int type = device.getType();
                if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                        || type == AudioDeviceInfo.TYPE_WIRED_HEADSET || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                        || type == AudioDeviceInfo.TYPE_USB_HEADSET || type == AudioDeviceInfo.TYPE_BLE_HEADSET
                        || type == AudioDeviceInfo.TYPE_BLE_SPEAKER) {
                    interrupted("routeChanged");
                    break;
                }
            }
        }
    };

    // A call shows in the audio mode, while Rook speaks or records.
    private final AudioManager.OnModeChangedListener calls = Build.VERSION.SDK_INT >= 31 ? change -> {
        if (mode != null && (change == AudioManager.MODE_RINGTONE || change == AudioManager.MODE_IN_CALL)) {
            interrupted("call");
        }
    } : null;

    @Override
    public void load() {
        audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        audio.registerAudioDeviceCallback(devices, main);
        if (Build.VERSION.SDK_INT >= 31) audio.addOnModeChangedListener(getContext().getMainExecutor(), calls);
    }

    @PluginMethod
    public void beginRecording(PluginCall call) {
        begin(call, "recording", AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE);
    }

    // WebView's own AudioFocusDelegate takes focus each time a clip starts, and a second request here always loses
    // to it. So Rook only notes that it speaks, and hears a call from the audio mode or a headset from the route.
    @PluginMethod
    public void beginSpeaking(PluginCall call) {
        main.post(() -> {
            main.removeCallbacks(settle);
            if (!"speaking".equals(mode)) {
                release();
                mode = "speaking";
                speaking = true;
            }
            call.resolve(new JSObject().put("granted", true));
        });
    }

    private void begin(PluginCall call, String next, int gain) {
        main.post(() -> {
            main.removeCallbacks(settle);
            if (next.equals(mode)) {
                call.resolve(new JSObject().put("granted", true));
                return;
            }
            release();
            // WebView's AudioFocusDelegate also takes focus inside the app, so a loss is no sign of a call. Only where
            // the audio mode cannot be heard (before API 31) does a loss still stop the recording.
            AudioManager.OnAudioFocusChangeListener requested = change -> {
                if (change < 0 && next.equals(mode) && Build.VERSION.SDK_INT < 31) interrupted("focusLost");
            };
            int result;
            if (Build.VERSION.SDK_INT >= 26) {
                AudioAttributes attributes = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
                focus = new AudioFocusRequest.Builder(gain).setAudioAttributes(attributes)
                    .setWillPauseWhenDucked(true).setOnAudioFocusChangeListener(requested, main).build();
                result = audio.requestAudioFocus(focus);
            } else {
                result = audio.requestAudioFocus(requested, AudioManager.STREAM_MUSIC, gain);
            }
            boolean granted = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            if (granted) {
                mode = next;
                listener = requested;
            } else {
                focus = null;
            }
            call.resolve(new JSObject().put("granted", granted));
        });
    }

    @PluginMethod
    public void endRecording(PluginCall call) {
        main.post(() -> { if ("recording".equals(mode)) release(); });
        call.resolve();
    }

    @PluginMethod
    public void endSpeaking(PluginCall call) {
        main.post(() -> {
            if ("speaking".equals(mode)) {
                if (call.getBoolean("immediate", false)) {
                    release();
                } else {
                    main.removeCallbacks(settle);
                    main.postDelayed(settle, 700);
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void reset(PluginCall call) {
        main.post(this::release);
        call.resolve();
    }

    private void interrupted(String reason) {
        if (mode == null) return;
        String previous = mode;
        release();
        notifyListeners("interrupted", new JSObject().put("mode", previous).put("reason", reason));
    }

    private void release() {
        main.removeCallbacks(settle);
        mode = null;
        speaking = false;
        if (Build.VERSION.SDK_INT >= 26 && focus != null) audio.abandonAudioFocusRequest(focus);
        else if (listener != null) audio.abandonAudioFocus(listener);
        listener = null;
        focus = null;
    }

    @Override
    protected void handleOnDestroy() {
        audio.unregisterAudioDeviceCallback(devices);
        if (Build.VERSION.SDK_INT >= 31) audio.removeOnModeChangedListener(calls);
        main.post(this::release);
    }
}
