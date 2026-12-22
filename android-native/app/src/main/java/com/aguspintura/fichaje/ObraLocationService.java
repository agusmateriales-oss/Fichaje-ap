package com.aguspintura.fichaje;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Random;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class ObraLocationService extends Service {
    public static final String PREFS_NAME = "aguspintura_bg_prefs";
    public static final String KEY_ENABLED = "enabled";
    public static final String KEY_API_KEY = "apiKey";
    public static final String KEY_PROJECT_ID = "projectId";
    public static final String KEY_DATABASE_ID = "databaseId";
    public static final String KEY_UID = "uid";
    public static final String KEY_PAINTER_ID = "painterId";
    public static final String KEY_DISPLAY_NAME = "displayName";
    public static final String KEY_REFRESH_TOKEN = "refreshToken";
    public static final String KEY_ID_TOKEN = "idToken";
    public static final String KEY_OBRAS_JSON = "obrasJson";
    public static final String KEY_ACTIVE_ENTRY_JSON = "activeEntryJson";
    public static final String KEY_AUTO_CLOCK_IN = "autoClockIn";
    public static final String KEY_AUTO_CLOCK_OUT = "autoClockOut";
    public static final String KEY_LAST_EVENT_TEXT = "lastEventText";
    public static final String KEY_LAST_EVENT_AT = "lastEventAt";
    public static final String KEY_LAST_CHECK_AT = "lastCheckAt";
    public static final String KEY_PENDING_EVENTS_JSON = "pendingEventsJson";
    public static final String KEY_OUTSIDE_HITS = "outsideHits";
    public static final String KEY_INSIDE_HITS = "insideHits";
    public static final String KEY_INSIDE_OBRA_ID = "insideObraId";
    public static final String KEY_LAST_ACTION_MS = "lastActionMs";

    public static final String ACTION_BG_EVENT = "com.aguspintura.fichaje.BG_EVENT";
    public static final String EXTRA_EVENT_TYPE = "eventType";
    public static final String EXTRA_MESSAGE = "message";

    private static final String CHANNEL_PERSISTENT_ID = "aguspintura_tracking";
    private static final String CHANNEL_ALERTS_ID = "aguspintura_alerts";
    private static final int NOTIFICATION_ID_PERSISTENT = 1001;
    private static final int NOTIFICATION_ID_ALERT_BASE = 2000;

    private static final long CHECK_INTERVAL_MS = 30_000L;
    private static final long GPS_FIX_TIMEOUT_MS = 12_000L;
    private static final long ACTION_GRACE_MS = 30_000L;
    private static final double MIN_EXIT_BUFFER_METERS = 40.0;
    private static final double EXIT_BUFFER_RATIO = 0.25;
    private static final double MIN_MAX_ACCURACY_METERS = 150.0;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private final Random random = new Random();

    private LocationManager locationManager;
    private volatile boolean isRunning = false;
    private volatile boolean isChecking = false;
    private LocationListener activeListener;
    private Runnable timeoutRunnable;
    private Location bestLocation;
    private PowerManager.WakeLock currentWakeLock;

    private final Runnable checkLoopRunnable = new Runnable() {
        @Override
        public void run() {
            if (!isRunning) {
                return;
            }
            startSingleLocationCheck();
            mainHandler.postDelayed(this, CHECK_INTERVAL_MS);
        }
    };

    public static boolean hasForegroundLocationPermission(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    public static boolean hasBackgroundLocationPermission(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return hasForegroundLocationPermission(context);
        }
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        createNotificationChannels();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!hasForegroundLocationPermission(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        prefs.edit().putBoolean(KEY_ENABLED, true).apply();

        Notification notification = buildPersistentNotification(buildStatusSubtitle(prefs));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                    NOTIFICATION_ID_PERSISTENT,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            );
        } else {
            startForeground(NOTIFICATION_ID_PERSISTENT, notification);
        }

        if (!isRunning) {
            isRunning = true;
            mainHandler.removeCallbacks(checkLoopRunnable);
            mainHandler.postDelayed(checkLoopRunnable, 2000L);
        } else {
            updatePersistentNotification(buildStatusSubtitle(prefs));
        }

        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        isRunning = false;
        mainHandler.removeCallbacks(checkLoopRunnable);
        cleanupLocationRequest();
        releaseWakeLock();
        networkExecutor.shutdownNow();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }
        NotificationChannel trackingChannel = new NotificationChannel(
                CHANNEL_PERSISTENT_ID,
                "Seguimiento en obra",
                NotificationManager.IMPORTANCE_LOW
        );
        trackingChannel.setDescription("Detecta automáticamente si estás en una obra o si ya saliste.");
        trackingChannel.setShowBadge(false);
        manager.createNotificationChannel(trackingChannel);

        NotificationChannel alertsChannel = new NotificationChannel(
                CHANNEL_ALERTS_ID,
                "Fichajes automáticos",
                NotificationManager.IMPORTANCE_HIGH
        );
        alertsChannel.setDescription("Avisa cuando la app marca ingreso o salida automática.");
        manager.createNotificationChannel(alertsChannel);
    }

    private Notification buildPersistentNotification(String subtitle) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 0, openIntent, flags);

        return new NotificationCompat.Builder(this, CHANNEL_PERSISTENT_ID)
                .setContentTitle("Aguspintura · GPS en obra")
                .setContentText(subtitle)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pendingIntent)
                .build();
    }

    private void updatePersistentNotification(String subtitle) {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.notify(NOTIFICATION_ID_PERSISTENT, buildPersistentNotification(subtitle));
        }
    }

    private void showAlertNotification(String title, String body) {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(this, 1, openIntent, flags);

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ALERTS_ID)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pendingIntent)
                .build();
        manager.notify(NOTIFICATION_ID_ALERT_BASE + random.nextInt(500), notification);
    }

    private String buildStatusSubtitle(SharedPreferences prefs) {
        String activeJson = prefs.getString(KEY_ACTIVE_ENTRY_JSON, null);
        if (activeJson != null && !activeJson.isEmpty()) {
            try {
                JSONObject entry = new JSONObject(activeJson);
                String obraName = entry.optString("obraName", "Obra");
                return "En " + obraName + " · Controlando salida automática";
            } catch (Exception ignored) {
                // fallback below
            }
        }
        boolean autoIn = prefs.getBoolean(KEY_AUTO_CLOCK_IN, false);
        return autoIn
                ? "Controlando llegada automática a obra"
                : "Listo para detectar salidas cuando fiches";
    }

    private void acquireWakeLock() {
        releaseWakeLock();
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                currentWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Aguspintura::ObraGps");
                currentWakeLock.setReferenceCounted(false);
                currentWakeLock.acquire(20_000L);
            }
        } catch (Exception ignored) {
            // Ignore wake lock failures
        }
    }

    private void releaseWakeLock() {
        try {
            if (currentWakeLock != null && currentWakeLock.isHeld()) {
                currentWakeLock.release();
            }
        } catch (Exception ignored) {
            // Ignore
        }
        currentWakeLock = null;
    }

    private void cleanupLocationRequest() {
        if (timeoutRunnable != null) {
            mainHandler.removeCallbacks(timeoutRunnable);
            timeoutRunnable = null;
        }
        if (activeListener != null && locationManager != null) {
            try {
                locationManager.removeUpdates(activeListener);
            } catch (Exception ignored) {
                // Ignore
            }
        }
        activeListener = null;
    }

    @SuppressLint("MissingPermission")
    private void startSingleLocationCheck() {
        if (isChecking || locationManager == null || !hasForegroundLocationPermission(this)) {
            return;
        }
        isChecking = true;
        bestLocation = null;
        acquireWakeLock();

        // Retry any pending unsynced events opportunistically
        networkExecutor.execute(this::retryPendingEvents);

        activeListener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                if (location == null) {
                    return;
                }
                if (bestLocation == null || location.getAccuracy() < bestLocation.getAccuracy()) {
                    bestLocation = location;
                }
                // High-accuracy fresh fix achieved early -> finish immediately
                if (location.getAccuracy() <= 35f && LocationManager.GPS_PROVIDER.equals(location.getProvider())) {
                    finishLocationCheck();
                }
            }

            @Override
            public void onStatusChanged(String provider, int status, Bundle extras) {
            }

            @Override
            public void onProviderEnabled(String provider) {
            }

            @Override
            public void onProviderDisabled(String provider) {
            }
        };

        boolean requestedAny = false;
        try {
            if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                locationManager.requestLocationUpdates(
                        LocationManager.GPS_PROVIDER,
                        0L,
                        0f,
                        activeListener,
                        Looper.getMainLooper()
                );
                requestedAny = true;
            }
        } catch (Exception ignored) {
        }
        try {
            if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                locationManager.requestLocationUpdates(
                        LocationManager.NETWORK_PROVIDER,
                        0L,
                        0f,
                        activeListener,
                        Looper.getMainLooper()
                );
                requestedAny = true;
            }
        } catch (Exception ignored) {
        }

        if (!requestedAny) {
            cleanupLocationRequest();
            isChecking = false;
            releaseWakeLock();
            return;
        }

        timeoutRunnable = this::finishLocationCheck;
        mainHandler.postDelayed(timeoutRunnable, GPS_FIX_TIMEOUT_MS);
    }

    private void finishLocationCheck() {
        cleanupLocationRequest();
        final Location fix = bestLocation;
        bestLocation = null;
        if (fix == null) {
            isChecking = false;
            releaseWakeLock();
            return;
        }

        networkExecutor.execute(() -> {
            try {
                evaluateLocation(fix);
            } finally {
                isChecking = false;
                releaseWakeLock();
            }
        });
    }

    private void evaluateLocation(Location fix) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        long nowMs = System.currentTimeMillis();
        prefs.edit().putLong(KEY_LAST_CHECK_AT, nowMs).apply();

        long lastActionMs = prefs.getLong(KEY_LAST_ACTION_MS, 0L);
        if (nowMs - lastActionMs < ACTION_GRACE_MS) {
            return;
        }

        String obrasJson = prefs.getString(KEY_OBRAS_JSON, "[]");
        JSONArray obras;
        try {
            obras = new JSONArray(obrasJson);
        } catch (Exception e) {
            return;
        }
        if (obras.length() == 0) {
            return;
        }

        String activeJson = prefs.getString(KEY_ACTIVE_ENTRY_JSON, null);
        boolean autoClockOut = prefs.getBoolean(KEY_AUTO_CLOCK_OUT, true);
        boolean autoClockIn = prefs.getBoolean(KEY_AUTO_CLOCK_IN, false);

        if (activeJson != null && !activeJson.isEmpty()) {
            if (!autoClockOut) {
                return;
            }
            handleActiveEntryCheck(prefs, activeJson, obras, fix, nowMs);
        } else {
            if (!autoClockIn) {
                prefs.edit().putInt(KEY_OUTSIDE_HITS, 0).apply();
                return;
            }
            handleAutoClockInCheck(prefs, obras, fix, nowMs);
        }
    }

    private void handleActiveEntryCheck(
            SharedPreferences prefs,
            String activeJson,
            JSONArray obras,
            Location fix,
            long nowMs
    ) {
        try {
            JSONObject entry = new JSONObject(activeJson);
            String entryId = entry.optString("id", "");
            String obraId = entry.optString("obraId", "");
            String obraName = entry.optString("obraName", "Obra");
            String existingNote = entry.optString("note", "");
            long startMs = entry.optLong("clockInMs", 0L);

            if (entryId.isEmpty() || obraId.isEmpty()) {
                return;
            }
            if (startMs > 0 && nowMs - startMs < ACTION_GRACE_MS) {
                return;
            }

            JSONObject obra = findObraById(obras, obraId);
            if (obra == null) {
                return;
            }

            double radius = obra.optDouble("radiusMeters", 200.0);
            double maxAllowedAccuracy = Math.max(MIN_MAX_ACCURACY_METERS, radius);
            if (fix.getAccuracy() > maxAllowedAccuracy) {
                return;
            }

            double dist = haversineMeters(
                    fix.getLatitude(),
                    fix.getLongitude(),
                    obra.getDouble("lat"),
                    obra.getDouble("lng")
            );
            double exitThreshold = radius + Math.max(MIN_EXIT_BUFFER_METERS, radius * EXIT_BUFFER_RATIO);

            if (dist <= exitThreshold) {
                prefs.edit().putInt(KEY_OUTSIDE_HITS, 0).apply();
                return;
            }

            int hits = prefs.getInt(KEY_OUTSIDE_HITS, 0) + 1;
            if (hits < 2) {
                prefs.edit().putInt(KEY_OUTSIDE_HITS, hits).apply();
                updatePersistentNotification("Confirmando salida de " + obraName + " (" + formatDistance(dist) + ")...");
                return;
            }

            // Confirmed outside on 2 consecutive readings -> clock out!
            String autoNote = existingNote.isEmpty()
                    ? "Salida automática (APK segundo plano)"
                    : existingNote + " · Salida automática (APK segundo plano)";
            if (autoNote.length() > 240) {
                autoNote = autoNote.substring(0, 240);
            }

            JSONObject event = new JSONObject();
            event.put("id", "ev_" + nowMs + "_" + (100 + random.nextInt(899)));
            event.put("type", "clock_out");
            event.put("entryId", entryId);
            event.put("obraId", obraId);
            event.put("obraName", obraName);
            event.put("lat", fix.getLatitude());
            event.put("lng", fix.getLongitude());
            event.put("accuracy", Math.min(50000, Math.max(0, Math.round(fix.getAccuracy()))));
            event.put("distanceMeters", Math.max(-1, Math.round(dist)));
            event.put("note", autoNote);
            event.put("clientTimeMs", nowMs);
            event.put("synced", false);

            boolean synced = commitClockOutRest(prefs, event);
            event.put("synced", synced);
            appendPendingEvent(prefs, event);

            String timeLabel = new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date(nowMs));
            String msg = synced
                    ? "Salida automática marcada en " + obraName + " (" + timeLabel + ")."
                    : "Salida automática guardada sin señal (" + obraName + ", " + timeLabel + "). Se envía sola al volver los datos.";

            prefs.edit()
                    .remove(KEY_ACTIVE_ENTRY_JSON)
                    .putInt(KEY_OUTSIDE_HITS, 0)
                    .putInt(KEY_INSIDE_HITS, 0)
                    .putString(KEY_INSIDE_OBRA_ID, "")
                    .putLong(KEY_LAST_ACTION_MS, nowMs)
                    .putString(KEY_LAST_EVENT_TEXT, msg)
                    .putLong(KEY_LAST_EVENT_AT, nowMs)
                    .apply();

            updatePersistentNotification(buildStatusSubtitle(prefs));
            showAlertNotification("Salida automática · " + obraName, msg);
            broadcastEvent("clock_out", msg);
        } catch (Exception ignored) {
        }
    }

    private void handleAutoClockInCheck(
            SharedPreferences prefs,
            JSONArray obras,
            Location fix,
            long nowMs
    ) {
        try {
            JSONObject bestObra = null;
            double bestDist = Double.MAX_VALUE;

            for (int i = 0; i < obras.length(); i++) {
                JSONObject obra = obras.getJSONObject(i);
                if (!obra.optBoolean("active", true)) {
                    continue;
                }
                double radius = obra.optDouble("radiusMeters", 200.0);
                double maxAllowedAccuracy = Math.max(MIN_MAX_ACCURACY_METERS, radius);
                if (fix.getAccuracy() > maxAllowedAccuracy) {
                    continue;
                }
                double dist = haversineMeters(
                        fix.getLatitude(),
                        fix.getLongitude(),
                        obra.getDouble("lat"),
                        obra.getDouble("lng")
                );
                if (dist <= radius && dist < bestDist) {
                    bestDist = dist;
                    bestObra = obra;
                }
            }

            if (bestObra == null) {
                prefs.edit().putInt(KEY_INSIDE_HITS, 0).putString(KEY_INSIDE_OBRA_ID, "").apply();
                return;
            }

            String obraId = bestObra.optString("id", "");
            String obraName = bestObra.optString("name", "Obra");
            String prevObraId = prefs.getString(KEY_INSIDE_OBRA_ID, "");
            int hits = obraId.equals(prevObraId) ? prefs.getInt(KEY_INSIDE_HITS, 0) + 1 : 1;

            if (hits < 2) {
                prefs.edit()
                        .putString(KEY_INSIDE_OBRA_ID, obraId)
                        .putInt(KEY_INSIDE_HITS, hits)
                        .apply();
                updatePersistentNotification("Confirmando llegada a " + obraName + "...");
                return;
            }

            String entryId = "e_" + nowMs + "_" + randomAlphaNum(6);
            JSONObject event = new JSONObject();
            event.put("id", "ev_" + nowMs + "_" + (100 + random.nextInt(899)));
            event.put("type", "clock_in");
            event.put("entryId", entryId);
            event.put("obraId", obraId);
            event.put("obraName", obraName);
            event.put("lat", fix.getLatitude());
            event.put("lng", fix.getLongitude());
            event.put("accuracy", Math.min(50000, Math.max(0, Math.round(fix.getAccuracy()))));
            event.put("distanceMeters", Math.max(-1, Math.round(bestDist)));
            event.put("note", "Ingreso automático (APK segundo plano)");
            event.put("clientTimeMs", nowMs);
            event.put("synced", false);

            boolean synced = commitClockInRest(prefs, event);
            event.put("synced", synced);
            appendPendingEvent(prefs, event);

            JSONObject newActive = new JSONObject();
            newActive.put("id", entryId);
            newActive.put("obraId", obraId);
            newActive.put("obraName", obraName);
            newActive.put("note", "Ingreso automático (APK segundo plano)");
            newActive.put("clockInMs", nowMs);

            String timeLabel = new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date(nowMs));
            String msg = synced
                    ? "Ingreso automático marcado en " + obraName + " (" + timeLabel + ")."
                    : "Ingreso automático guardado sin señal (" + obraName + ", " + timeLabel + ").";

            prefs.edit()
                    .putString(KEY_ACTIVE_ENTRY_JSON, newActive.toString())
                    .putInt(KEY_OUTSIDE_HITS, 0)
                    .putInt(KEY_INSIDE_HITS, 0)
                    .putString(KEY_INSIDE_OBRA_ID, "")
                    .putLong(KEY_LAST_ACTION_MS, nowMs)
                    .putString(KEY_LAST_EVENT_TEXT, msg)
                    .putLong(KEY_LAST_EVENT_AT, nowMs)
                    .apply();

            updatePersistentNotification(buildStatusSubtitle(prefs));
            showAlertNotification("Ingreso automático · " + obraName, msg);
            broadcastEvent("clock_in", msg);
        } catch (Exception ignored) {
        }
    }

    private void retryPendingEvents() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        try {
            String raw = prefs.getString(KEY_PENDING_EVENTS_JSON, "[]");
            JSONArray list = new JSONArray(raw);
            if (list.length() == 0) {
                return;
            }
            boolean changed = false;
            for (int i = 0; i < list.length(); i++) {
                JSONObject ev = list.getJSONObject(i);
                if (ev.optBoolean("synced", false)) {
                    continue;
                }
                String type = ev.optString("type", "");
                boolean ok = false;
                if ("clock_out".equals(type)) {
                    ok = commitClockOutRest(prefs, ev);
                } else if ("clock_in".equals(type)) {
                    ok = commitClockInRest(prefs, ev);
                }
                if (ok) {
                    ev.put("synced", true);
                    changed = true;
                }
            }
            if (changed) {
                prefs.edit().putString(KEY_PENDING_EVENTS_JSON, list.toString()).apply();
            }
        } catch (Exception ignored) {
        }
    }

    private void appendPendingEvent(SharedPreferences prefs, JSONObject event) {
        try {
            JSONArray list = new JSONArray(prefs.getString(KEY_PENDING_EVENTS_JSON, "[]"));
            list.put(event);
            // Keep max 40 events in local history buffer
            while (list.length() > 40) {
                list.remove(0);
            }
            prefs.edit().putString(KEY_PENDING_EVENTS_JSON, list.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    private String refreshIdToken(SharedPreferences prefs) {
        String apiKey = prefs.getString(KEY_API_KEY, "");
        String refreshToken = prefs.getString(KEY_REFRESH_TOKEN, "");
        if (apiKey.isEmpty() || refreshToken.isEmpty()) {
            return prefs.getString(KEY_ID_TOKEN, "");
        }
        HttpURLConnection conn = null;
        try {
            URL url = new URL("https://securetoken.googleapis.com/v1/token?key=" + URLEncoder.encode(apiKey, "UTF-8"));
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            String body = "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refreshToken, "UTF-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                String resp = readStream(conn.getInputStream());
                JSONObject json = new JSONObject(resp);
                String newIdToken = json.optString("id_token", "");
                String newRefresh = json.optString("refresh_token", refreshToken);
                if (!newIdToken.isEmpty()) {
                    prefs.edit()
                            .putString(KEY_ID_TOKEN, newIdToken)
                            .putString(KEY_REFRESH_TOKEN, newRefresh)
                            .apply();
                    return newIdToken;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
        return prefs.getString(KEY_ID_TOKEN, "");
    }

    private boolean commitClockOutRest(SharedPreferences prefs, JSONObject ev) {
        try {
            String projectId = prefs.getString(KEY_PROJECT_ID, "");
            String databaseId = prefs.getString(KEY_DATABASE_ID, "(default)");
            if (projectId.isEmpty()) {
                return false;
            }
            String idToken = refreshIdToken(prefs);
            if (idToken.isEmpty()) {
                return false;
            }
            String entryId = ev.getString("entryId");
            String docName = "projects/" + projectId + "/databases/" + databaseId + "/documents/entries/" + entryId;

            JSONObject fields = new JSONObject();
            fields.put("status", strVal("completed"));
            fields.put("clockOutLat", doubleVal(ev.getDouble("lat")));
            fields.put("clockOutLng", doubleVal(ev.getDouble("lng")));
            fields.put("clockOutAccuracy", intVal(ev.getLong("accuracy")));
            fields.put("clockOutDistanceMeters", intVal(ev.getLong("distanceMeters")));
            fields.put("note", strVal(ev.optString("note", "Salida automática (APK segundo plano)")));

            JSONArray mask = new JSONArray();
            mask.put("status");
            mask.put("clockOutLat");
            mask.put("clockOutLng");
            mask.put("clockOutAccuracy");
            mask.put("clockOutDistanceMeters");
            mask.put("note");

            JSONArray transforms = new JSONArray();
            transforms.put(requestTimeTransform("clockOutAt"));
            transforms.put(requestTimeTransform("updatedAt"));

            JSONObject write = new JSONObject();
            write.put("update", new JSONObject().put("name", docName).put("fields", fields));
            write.put("updateMask", new JSONObject().put("fieldPaths", mask));
            write.put("updateTransforms", transforms);
            write.put("currentDocument", new JSONObject().put("exists", true));

            JSONObject payload = new JSONObject().put("writes", new JSONArray().put(write));
            return postFirestoreCommit(projectId, databaseId, idToken, payload);
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean commitClockInRest(SharedPreferences prefs, JSONObject ev) {
        try {
            String projectId = prefs.getString(KEY_PROJECT_ID, "");
            String databaseId = prefs.getString(KEY_DATABASE_ID, "(default)");
            String uid = prefs.getString(KEY_UID, "");
            String painterId = prefs.getString(KEY_PAINTER_ID, "");
            String displayName = prefs.getString(KEY_DISPLAY_NAME, "Pintor");
            if (projectId.isEmpty() || uid.isEmpty() || painterId.isEmpty()) {
                return false;
            }
            String idToken = refreshIdToken(prefs);
            if (idToken.isEmpty()) {
                return false;
            }

            String entryId = ev.getString("entryId");
            String docName = "projects/" + projectId + "/databases/" + databaseId + "/documents/entries/" + entryId;

            JSONObject fields = new JSONObject();
            fields.put("userId", strVal(uid));
            fields.put("painterId", strVal(painterId));
            fields.put("userName", strVal(displayName));
            fields.put("obraId", strVal(ev.getString("obraId")));
            fields.put("obraName", strVal(ev.getString("obraName")));
            fields.put("status", strVal("active"));
            fields.put("clockInLat", doubleVal(ev.getDouble("lat")));
            fields.put("clockInLng", doubleVal(ev.getDouble("lng")));
            fields.put("clockInAccuracy", intVal(ev.getLong("accuracy")));
            fields.put("clockInDistanceMeters", intVal(ev.getLong("distanceMeters")));
            fields.put("clockInWithinGeofence", boolVal(true));
            fields.put("clockOutAt", nullVal());
            fields.put("clockOutLat", nullVal());
            fields.put("clockOutLng", nullVal());
            fields.put("clockOutAccuracy", nullVal());
            fields.put("clockOutDistanceMeters", nullVal());
            fields.put("note", strVal(ev.optString("note", "Ingreso automático (APK segundo plano)")));

            JSONArray transforms = new JSONArray();
            transforms.put(requestTimeTransform("clockInAt"));
            transforms.put(requestTimeTransform("updatedAt"));

            JSONObject write = new JSONObject();
            write.put("update", new JSONObject().put("name", docName).put("fields", fields));
            write.put("updateTransforms", transforms);
            write.put("currentDocument", new JSONObject().put("exists", false));

            JSONObject payload = new JSONObject().put("writes", new JSONArray().put(write));
            return postFirestoreCommit(projectId, databaseId, idToken, payload);
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean postFirestoreCommit(String projectId, String databaseId, String idToken, JSONObject payload) {
        HttpURLConnection conn = null;
        try {
            String endpoint = "https://firestore.googleapis.com/v1/projects/" + projectId
                    + "/databases/" + databaseId + "/documents:commit";
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(10000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + idToken);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception ignored) {
            return false;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private void broadcastEvent(String type, String message) {
        Intent intent = new Intent(ACTION_BG_EVENT);
        intent.setPackage(getPackageName());
        intent.putExtra(EXTRA_EVENT_TYPE, type);
        intent.putExtra(EXTRA_MESSAGE, message);
        sendBroadcast(intent);
    }

    private static JSONObject findObraById(JSONArray obras, String id) {
        for (int i = 0; i < obras.length(); i++) {
            try {
                JSONObject o = obras.getJSONObject(i);
                if (id.equals(o.optString("id", ""))) {
                    return o;
                }
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private static double haversineMeters(double lat1, double lng1, double lat2, double lng2) {
        double earthRadius = 6371000.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        double c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return earthRadius * c;
    }

    private static String formatDistance(double meters) {
        if (meters >= 1000) {
            return String.format(Locale.getDefault(), "%.1f km", meters / 1000.0);
        }
        return Math.round(meters) + " m";
    }

    private String randomAlphaNum(int len) {
        String chars = "abcdefghijklmnopqrstuvwxyz0123456789";
        StringBuilder sb = new StringBuilder(len);
        for (int i = 0; i < len; i++) {
            sb.append(chars.charAt(random.nextInt(chars.length())));
        }
        return sb.toString();
    }

    private static String readStream(InputStream stream) throws Exception {
        BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) {
            sb.append(line);
        }
        return sb.toString();
    }

    private static JSONObject strVal(String value) throws Exception {
        return new JSONObject().put("stringValue", value);
    }

    private static JSONObject doubleVal(double value) throws Exception {
        return new JSONObject().put("doubleValue", value);
    }

    private static JSONObject intVal(long value) throws Exception {
        return new JSONObject().put("integerValue", String.valueOf(value));
    }

    private static JSONObject boolVal(boolean value) throws Exception {
        return new JSONObject().put("booleanValue", value);
    }

    private static JSONObject nullVal() throws Exception {
        return new JSONObject().put("nullValue", JSONObject.NULL);
    }

    private static JSONObject requestTimeTransform(String fieldPath) throws Exception {
        return new JSONObject()
                .put("fieldPath", fieldPath)
                .put("setToServerValue", "REQUEST_TIME");
    }
}
