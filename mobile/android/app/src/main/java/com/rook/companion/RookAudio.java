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

    @Override
    public void load() {
        audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        audio.registerAudioDeviceCallback(devices, main);
    }

    @PluginMethod
    public void beginRecording(PluginCall call) {
        begin(call, "recording", AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE);
    }

    @PluginMethod
    public void beginSpeaking(PluginCall call) {
        begin(call, "speaking", AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
    }

    private void begin(PluginCall call, String next, int gain) {
        main.post(() -> {
            main.removeCallbacks(settle);
            if (next.equals(mode)) {
                call.resolve(new JSObject().put("granted", true));
                return;
            }
            release();
            AudioManager.OnAudioFocusChangeListener requested = change -> {
                if (change < 0 && next.equals(mode)) interrupted("focusLost");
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
        if (Build.VERSION.SDK_INT >= 26 && focus != null) audio.abandonAudioFocusRequest(focus);
        else if (listener != null) audio.abandonAudioFocus(listener);
        listener = null;
        focus = null;
    }

    @Override
    protected void handleOnDestroy() {
        audio.unregisterAudioDeviceCallback(devices);
        main.post(this::release);
    }
}
