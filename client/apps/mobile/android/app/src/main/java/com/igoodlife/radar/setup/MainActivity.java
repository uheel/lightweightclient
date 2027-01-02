package com.igoodlife.radar.setup;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(FhkBlePlugin.class);
        registerPlugin(PredictiveBackPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
