package io.cloudtak.plugins.videorelay;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.SystemClock;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONException;

import java.util.Arrays;
import java.util.List;

/**
 * Starts and stops {@link VideoRelayService} and passes its reports to the web app. The relay runs
 * in another process, so nothing here touches the Go code.
 */
@CapacitorPlugin(
    name = "VideoRelay",
    permissions = { @Permission(alias = "localNetwork", strings = { "android.permission.ACCESS_LOCAL_NETWORK" }) }
)
public class VideoRelayPlugin extends Plugin {

    /** A report older than this means the relay is gone */
    private static final long REPORT_MAX_AGE_MS = 3000;

    private JSObject lastReport;
    private long lastReportAt;

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String json = intent.getStringExtra(VideoRelayService.EXTRA_STATUS);
            if (json == null) return;
            try {
                lastReport = new JSObject(json);
                lastReportAt = SystemClock.elapsedRealtime();
                notifyListeners("status", lastReport);
            } catch (JSONException e) {
                // a report the service did not write
            }
        }
    };

    @Override
    public void load() {
        ContextCompat.registerReceiver(
            getContext(),
            receiver,
            new IntentFilter(VideoRelayService.ACTION_STATUS),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(receiver);
    }

    @PluginMethod
    public void isSupported(PluginCall call) {
        // the processors build-android.sh builds for
        List<String> abis = Arrays.asList(Build.SUPPORTED_ABIS);
        JSObject result = new JSObject();
        result.put("supported", abis.contains("arm64-v8a") || abis.contains("armeabi-v7a"));
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 37 && getPermissionState("localNetwork") != PermissionState.GRANTED) {
            requestPermissionForAlias("localNetwork", call, "localNetworkResult");
            return;
        }
        launch(call);
    }

    @PermissionCallback
    private void localNetworkResult(PluginCall call) {
        if (getPermissionState("localNetwork") != PermissionState.GRANTED) {
            call.reject("Local network access is off. Allow it in the phone's settings for TAK.NZ, under Permissions.");
            return;
        }
        launch(call);
    }

    private void launch(PluginCall call) {
        String source = call.getString("source");
        String destination = call.getString("destination");
        if (source == null || destination == null) {
            call.reject("source and destination are required");
            return;
        }

        lastReport = null;
        Intent intent = new Intent(getContext(), VideoRelayService.class)
            .putExtra(VideoRelayService.EXTRA_SOURCE, source)
            .putExtra(VideoRelayService.EXTRA_DESTINATION, destination);
        JSObject marker = call.getObject("marker");
        if (marker != null) {
            intent
                .putExtra(VideoRelayService.EXTRA_MARKER_URL, marker.getString("url"))
                .putExtra(VideoRelayService.EXTRA_TOKEN, marker.getString("token"));
        }
        try {
            ContextCompat.startForegroundService(getContext(), intent);
        } catch (RuntimeException e) {
            call.reject("Android did not allow the relay to start: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        String token = call.getString("token");
        if (token == null) {
            call.reject("token is required");
            return;
        }
        try {
            getContext().startService(new Intent(getContext(), VideoRelayService.class)
                .setAction(VideoRelayService.ACTION_TOKEN)
                .putExtra(VideoRelayService.EXTRA_TOKEN, token));
        } catch (RuntimeException e) {
            call.reject("The relay could not take the new token: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), VideoRelayService.class));
        lastReport = null;
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        if (lastReport != null && SystemClock.elapsedRealtime() - lastReportAt < REPORT_MAX_AGE_MS) {
            call.resolve(lastReport);
            return;
        }
        JSObject result = new JSObject();
        result.put("running", false);
        call.resolve(result);
    }
}
