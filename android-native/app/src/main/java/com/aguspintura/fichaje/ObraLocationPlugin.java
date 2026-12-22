package com.aguspintura.fichaje;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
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

@CapacitorPlugin(
        name = "ObraLocation",
        permissions = {
                @Permission(
                        alias = "location",
                        strings = {
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION
                        }
                ),
                @Permission(
                        alias = "background",
                        strings = { Manifest.permission.ACCESS_BACKGROUND_LOCATION }
                ),
                @Permission(
                        alias = "notifications",
                        strings = { Manifest.permission.POST_NOTIFICATIONS }
                )
        }
)
public class ObraLocationPlugin extends Plugin {
    private BroadcastReceiver eventReceiver;

    @Override
    public void load() {
        eventReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                JSObject payload = new JSObject();
                payload.put("type", intent.getStringExtra(ObraLocationService.EXTRA_EVENT_TYPE));
                payload.put("message", intent.getStringExtra(ObraLocationService.EXTRA_MESSAGE));
                notifyListeners("bgEvent", payload);
            }
        };
        IntentFilter filter = new IntentFilter(ObraLocationService.ACTION_BG_EVENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(eventReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(eventReceiver, filter);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (eventReceiver != null) {
            try {
                getContext().unregisterReceiver(eventReceiver);
            } catch (Exception ignored) {
            }
            eventReceiver = null;
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void requestPermissionsAndBattery(PluginCall call) {
        if (!ObraLocationService.hasForegroundLocationPermission(getContext())) {
            requestPermissionForAlias("location", call, "onLocationPermResult");
            return;
        }
        continuePermissionsAfterLocation(call);
    }

    @PermissionCallback
    private void onLocationPermResult(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED
                && !ObraLocationService.hasForegroundLocationPermission(getContext())) {
            call.resolve(buildStatusObject());
            return;
        }
        continuePermissionsAfterLocation(call);
    }

    private void continuePermissionsAfterLocation(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("notifications", call, "onNotificationsPermResult");
            return;
        }
        continuePermissionsAfterNotifications(call);
    }

    @PermissionCallback
    private void onNotificationsPermResult(PluginCall call) {
        continuePermissionsAfterNotifications(call);
    }

    private void continuePermissionsAfterNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && !ObraLocationService.hasBackgroundLocationPermission(getContext())) {
            requestPermissionForAlias("background", call, "onBackgroundPermResult");
            return;
        }
        openBatteryOptimizationIfNeeded();
        call.resolve(buildStatusObject());
    }

    @PermissionCallback
    private void onBackgroundPermResult(PluginCall call) {
        openBatteryOptimizationIfNeeded();
        call.resolve(buildStatusObject());
    }

    private void openBatteryOptimizationIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return;
        }
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        if (pm == null || pm.isIgnoringBatteryOptimizations(getContext().getPackageName())) {
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception ignored) {
        }
    }

    @PluginMethod
    public void syncConfig(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(ObraLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = prefs.edit();

        if (call.getData().has("apiKey")) {
            ed.putString(ObraLocationService.KEY_API_KEY, call.getString("apiKey", ""));
        }
        if (call.getData().has("projectId")) {
            ed.putString(ObraLocationService.KEY_PROJECT_ID, call.getString("projectId", ""));
        }
        if (call.getData().has("databaseId")) {
            ed.putString(ObraLocationService.KEY_DATABASE_ID, call.getString("databaseId", "(default)"));
        }
        if (call.getData().has("uid")) {
            ed.putString(ObraLocationService.KEY_UID, call.getString("uid", ""));
        }
        if (call.getData().has("painterId")) {
            ed.putString(ObraLocationService.KEY_PAINTER_ID, call.getString("painterId", ""));
        }
        if (call.getData().has("displayName")) {
            ed.putString(ObraLocationService.KEY_DISPLAY_NAME, call.getString("displayName", "Pintor"));
        }
        if (call.getData().has("refreshToken")) {
            String rt = call.getString("refreshToken", "");
            if (rt != null && !rt.isEmpty()) {
                ed.putString(ObraLocationService.KEY_REFRESH_TOKEN, rt);
            }
        }
        if (call.getData().has("idToken")) {
            String token = call.getString("idToken", "");
            if (token != null && !token.isEmpty()) {
                ed.putString(ObraLocationService.KEY_ID_TOKEN, token);
            }
        }
        if (call.getData().has("obras")) {
            JSArray obras = call.getArray("obras", new JSArray());
            ed.putString(ObraLocationService.KEY_OBRAS_JSON, obras.toString());
        }
        if (call.getData().has("activeEntry")) {
            JSObject entry = call.getObject("activeEntry", null);
            if (entry == null) {
                ed.remove(ObraLocationService.KEY_ACTIVE_ENTRY_JSON);
                ed.putInt(ObraLocationService.KEY_OUTSIDE_HITS, 0);
            } else {
                ed.putString(ObraLocationService.KEY_ACTIVE_ENTRY_JSON, entry.toString());
            }
        }
        if (call.getData().has("autoClockIn")) {
            ed.putBoolean(ObraLocationService.KEY_AUTO_CLOCK_IN, Boolean.TRUE.equals(call.getBoolean("autoClockIn", false)));
        }
        if (call.getData().has("autoClockOut")) {
            ed.putBoolean(ObraLocationService.KEY_AUTO_CLOCK_OUT, Boolean.TRUE.equals(call.getBoolean("autoClockOut", true)));
        }
        ed.apply();

        if (prefs.getBoolean(ObraLocationService.KEY_ENABLED, false)
                && ObraLocationService.hasForegroundLocationPermission(getContext())) {
            try {
                ContextCompat.startForegroundService(getContext(), new Intent(getContext(), ObraLocationService.class));
            } catch (Exception ignored) {
            }
        }
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void startMonitoring(PluginCall call) {
        if (!ObraLocationService.hasForegroundLocationPermission(getContext())) {
            call.reject("Primero otorgá permiso de ubicación al celular.");
            return;
        }
        SharedPreferences prefs = getContext().getSharedPreferences(ObraLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(ObraLocationService.KEY_ENABLED, true).apply();
        try {
            ContextCompat.startForegroundService(getContext(), new Intent(getContext(), ObraLocationService.class));
        } catch (Exception e) {
            call.reject("No se pudo iniciar el rastreo en segundo plano: " + e.getMessage());
            return;
        }
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void stopMonitoring(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(ObraLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
                .putBoolean(ObraLocationService.KEY_ENABLED, false)
                .putInt(ObraLocationService.KEY_OUTSIDE_HITS, 0)
                .putInt(ObraLocationService.KEY_INSIDE_HITS, 0)
                .apply();
        getContext().stopService(new Intent(getContext(), ObraLocationService.class));
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void getPendingEvents(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(ObraLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        JSArray events = new JSArray();
        try {
            JSONArray raw = new JSONArray(prefs.getString(ObraLocationService.KEY_PENDING_EVENTS_JSON, "[]"));
            for (int i = 0; i < raw.length(); i++) {
                JSONObject obj = raw.getJSONObject(i);
                events.put(new JSObject(obj.toString()));
            }
        } catch (Exception ignored) {
        }
        JSObject result = new JSObject();
        result.put("events", events);
        call.resolve(result);
    }

    @PluginMethod
    public void clearPendingEvent(PluginCall call) {
        String id = call.getString("id", "");
        SharedPreferences prefs = getContext().getSharedPreferences(ObraLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        try {
            JSONArray raw = new JSONArray(prefs.getString(ObraLocationService.KEY_PENDING_EVENTS_JSON, "[]"));
            JSONArray next = new JSONArray();
            for (int i = 0; i < raw.length(); i++) {
                JSONObject obj = raw.getJSONObject(i);
                if (!id.equals(obj.optString("id", ""))) {
                    next.put(obj);
                }
            }
            prefs.edit().putString(ObraLocationService.KEY_PENDING_EVENTS_JSON, next.toString()).apply();
        } catch (Exception ignored) {
        }
        call.resolve();
    }

    private JSObject buildStatusObject() {
        SharedPreferences prefs = getContext().getSharedPreferences(ObraLocationService.PREFS_NAME, Context.MODE_PRIVATE);
        boolean batteryOk = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            batteryOk = pm == null || pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        }
        boolean notifOk = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            notifOk = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        }
        int pendingUnsynced = 0;
        try {
            JSONArray raw = new JSONArray(prefs.getString(ObraLocationService.KEY_PENDING_EVENTS_JSON, "[]"));
            for (int i = 0; i < raw.length(); i++) {
                if (!raw.getJSONObject(i).optBoolean("synced", false)) {
                    pendingUnsynced++;
                }
            }
        } catch (Exception ignored) {
        }

        JSObject obj = new JSObject();
        obj.put("supported", true);
        obj.put("running", prefs.getBoolean(ObraLocationService.KEY_ENABLED, false));
        obj.put("hasLocationPermission", ObraLocationService.hasForegroundLocationPermission(getContext()));
        obj.put("hasBackgroundPermission", ObraLocationService.hasBackgroundLocationPermission(getContext()));
        obj.put("hasNotificationPermission", notifOk);
        obj.put("batteryOptimizationIgnored", batteryOk);
        obj.put("autoClockIn", prefs.getBoolean(ObraLocationService.KEY_AUTO_CLOCK_IN, false));
        obj.put("autoClockOut", prefs.getBoolean(ObraLocationService.KEY_AUTO_CLOCK_OUT, true));
        obj.put("lastEventText", prefs.getString(ObraLocationService.KEY_LAST_EVENT_TEXT, ""));
        obj.put("lastEventAt", prefs.getLong(ObraLocationService.KEY_LAST_EVENT_AT, 0L));
        obj.put("lastCheckAt", prefs.getLong(ObraLocationService.KEY_LAST_CHECK_AT, 0L));
        obj.put("pendingUnsynced", pendingUnsynced);
        return obj;
    }
}
