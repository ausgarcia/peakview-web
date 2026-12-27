package com.ausgarcia.peakview;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(PeakViewPlugin.class);
        super.onCreate(savedInstanceState);
        SystemBarStyle dark = SystemBarStyle.dark(Color.TRANSPARENT);
        EdgeToEdge.enable(this, dark, dark);
        // A recreated activity still holds the intent it already handled.
        if (savedInstanceState != null) setIntent(new Intent());
        // There is no bridge when the phone has no usable WebView.
        if (getBridge() != null) getOnBackPressedDispatcher().addCallback(this, closeDialogOnBack);
    }

    private final OnBackPressedCallback closeDialogOnBack = new OnBackPressedCallback(true) {
        private static final String CLOSE_DIALOG =
            "(() => { const d = document.querySelector('dialog[open]'); d?.close(); return !!d; })()";

        @Override
        public void handleOnBackPressed() {
            getBridge().getWebView().evaluateJavascript(CLOSE_DIALOG, (closed) -> {
                if ("true".equals(closed)) return;
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            });
        }
    };
}
