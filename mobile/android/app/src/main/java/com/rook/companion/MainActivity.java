package com.rook.companion;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public final class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RookLink.class);
        registerPlugin(RookAudio.class);
        registerPlugin(RookShare.class);
        registerPlugin(RookDiscovery.class);
        registerPlugin(RookBackground.Controls.class);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void load() {
        super.load();
        RookLink link = (RookLink) bridge.getPlugin("RookLink").getInstance();
        RookShare share = (RookShare) bridge.getPlugin("RookShare").getInstance();
        bridge.setWebViewClient(new RookWebViewClient(bridge, link, share));
    }
}
