package io.cloudtak.plugins.videorelay;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

import org.json.JSONException;
import org.json.JSONObject;

import io.cloudtak.videorelay.relay.Relay;

/**
 * Runs the relay as a foreground service, with a wake lock and a Wi-Fi lock so that it goes on with
 * the screen off, and broadcasts its status to the app once a second.
 */
public class VideoRelayService extends Service {

    static final String ACTION_STATUS = "io.cloudtak.plugins.videorelay.STATUS";
    static final String ACTION_STOP = "io.cloudtak.plugins.videorelay.STOP";
    static final String EXTRA_STATUS = "status";
    static final String EXTRA_SOURCE = "source";
    static final String EXTRA_DESTINATION = "destination";
    static final String ACTION_TOKEN = "io.cloudtak.plugins.videorelay.TOKEN";
    static final String EXTRA_MARKER_URL = "markerUrl";
    static final String EXTRA_TOKEN = "token";

    private static final String TAG = "VideoRelay";
    private static final String CHANNEL = "video-relay";
    private static final int NOTIFICATION_ID = 4715;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private boolean stoppedByUser;
    private boolean relaying;
    private String startError;

    private final Runnable report = new Runnable() {
        @Override
        public void run() {
            broadcast(Relay.status());
            handler.postDelayed(this, 1000);
        }
    };

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_TOKEN.equals(intent.getAction())) {
            if (relaying) {
                Relay.setToken(intent.getStringExtra(EXTRA_TOKEN));
            } else {
                stopSelf();
            }
            return START_NOT_STICKY;
        }

        if (intent == null || ACTION_STOP.equals(intent.getAction())) {
            stoppedByUser = intent != null;
            stopSelf();
            return START_NOT_STICKY;
        }

        int type = Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE : 0;
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type);
        acquireLocks();

        handler.removeCallbacks(report);
        stoppedByUser = false;
        startError = null;
        try {
            Relay.stop();
            Relay.start(
                intent.getStringExtra(EXTRA_SOURCE),
                intent.getStringExtra(EXTRA_DESTINATION),
                string(intent, EXTRA_MARKER_URL),
                string(intent, EXTRA_TOKEN));
            relaying = true;
        } catch (Exception e) {
            // the addresses carry passwords, so only the reason is logged
            Log.e(TAG, "The relay did not start: " + e.getMessage());
            startError = e.getMessage();
            stopSelf();
            return START_NOT_STICKY;
        }
        report.run();
        return START_NOT_STICKY;
    }

    /** An extra which may be absent, as the empty string the relay expects */
    private static String string(Intent intent, String name) {
        String value = intent.getStringExtra(name);
        return value == null ? "" : value;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // the app was swiped away: nothing should go on sending
        stopSelf();
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(report);
        Relay.stop();
        releaseLocks();

        JSONObject last = new JSONObject();
        try {
            last.put("running", false);
            if (stoppedByUser) last.put("stoppedByUser", true);
            if (startError != null) last.put("startError", startError);
        } catch (JSONException e) {
            Log.e(TAG, "Could not write the last status", e);
        }
        broadcast(last.toString());
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void broadcast(String status) {
        sendBroadcast(new Intent(ACTION_STATUS).setPackage(getPackageName()).putExtra(EXTRA_STATUS, status));
    }

    private Notification notification() {
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager.class)
                .createNotificationChannel(new NotificationChannel(CHANNEL, "Video relay", NotificationManager.IMPORTANCE_LOW));
        }

        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent content = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(
            this, 1, new Intent(this, VideoRelayService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);

        // the app's own status bar icon, where it has one
        int icon = getResources().getIdentifier("ic_stat_notification", "drawable", getPackageName());

        return new NotificationCompat.Builder(this, CHANNEL)
            .setContentTitle("Relaying drone video")
            .setContentText("Tap to open the app")
            .setSmallIcon(icon != 0 ? icon : android.R.drawable.stat_sys_upload)
            .setContentIntent(content)
            .addAction(0, "Stop", stop)
            .setOngoing(true)
            .build();
    }

    private void acquireLocks() {
        if (wakeLock != null) return;
        wakeLock = getSystemService(PowerManager.class)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "cloudtak:video-relay");
        wakeLock.acquire();
        wifiLock = getApplicationContext().getSystemService(WifiManager.class)
            .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "cloudtak:video-relay");
        wifiLock.acquire();
    }

    private void releaseLocks() {
        if (wakeLock == null) return;
        wakeLock.release();
        wifiLock.release();
        wakeLock = null;
        wifiLock = null;
    }
}
