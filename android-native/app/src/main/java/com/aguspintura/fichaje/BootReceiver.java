package com.aguspintura.fichaje;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;

public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) {
            return;
        }
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !"android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            return;
        }
        boolean enabled = context
                .getSharedPreferences(ObraLocationService.PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(ObraLocationService.KEY_ENABLED, false);
        if (enabled && ObraLocationService.hasForegroundLocationPermission(context)) {
            try {
                ContextCompat.startForegroundService(context, new Intent(context, ObraLocationService.class));
            } catch (Exception ignored) {
                // Ignore if OS denies foreground service start on boot
            }
        }
    }
}
