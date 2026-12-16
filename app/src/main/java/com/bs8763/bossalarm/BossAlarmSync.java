package com.bs8763.bossalarm;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;

import javax.net.ssl.HttpsURLConnection;

/** Refreshes server-owned schedules while the board is closed. Android controls job timing. */
public final class BossAlarmSync extends JobService {
    private static final int PERIODIC_JOB = 4102;
    private static final int QUICK_JOB = 4103;
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

    // All board and job completions are reconciled on the main thread.
    private static long appliedServerTime;
    private static JSONArray appliedRows;
    private static boolean maintenance;

    private final Map<Integer, JobParameters> running = new HashMap<>();
    private final Handler handler = new Handler(Looper.getMainLooper());

    static void updateJobs(Context context, boolean refresh) {
        try {
            scheduleJobs(context, refresh);
        } catch (RuntimeException failure) {
            android.util.Log.w("BossAlarm", "Unable to update alarm jobs", failure);
        }
    }

    private static void scheduleJobs(Context context, boolean refresh) {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler == null) return;
        if (!BossAlarmReceiver.enabled(context) || !BossAlarmReceiver.canNotify(context)
                || BossSessionStore.read(context) == null) {
            scheduler.cancel(PERIODIC_JOB);
            scheduler.cancel(QUICK_JOB);
            return;
        }
        ComponentName service = new ComponentName(context, BossAlarmSync.class);
        if (scheduler.getPendingJob(PERIODIC_JOB) == null) {
            scheduler.schedule(new JobInfo.Builder(PERIODIC_JOB, service)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(15 * 60000L).setPersisted(true).build());
        }
        if (refresh && scheduler.getPendingJob(QUICK_JOB) == null) {
            scheduler.schedule(new JobInfo.Builder(QUICK_JOB, service)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setMinimumLatency(1000).build());
        }
    }

    static void clearSession(Context context) {
        BossSessionStore.clear(context);
        appliedRows = null;
        appliedServerTime = 0;
        maintenance = false;
        BossAlarmReceiver.cancelAll(context);
        updateJobs(context, false);
    }

    static void apply(Context context, JSONArray rows, boolean underMaintenance, String serverTime) throws JSONException {
        long timestamp;
        try {
            timestamp = Instant.parse(serverTime).toEpochMilli();
        } catch (RuntimeException ignored) {
            timestamp = 0;
        }
        if (timestamp < appliedServerTime) return;
        appliedRows = rows;
        appliedServerTime = timestamp;
        maintenance = underMaintenance;
        reapply(context);
    }

    static void reapply(Context context) {
        if (appliedRows == null) return;
        try {
            BossAlarmPlan.reconcile(context, appliedRows, maintenance);
        } catch (JSONException | RuntimeException invalid) {
            android.util.Log.w("BossAlarm", "Unable to reuse alarm snapshot", invalid);
        }
    }

    static JSONArray currentBosses() {
        return appliedRows;
    }

    @Override public boolean onStartJob(JobParameters params) {
        String token = BossSessionStore.read(this);
        if (token == null || !BossAlarmReceiver.enabled(this) || !BossAlarmReceiver.canNotify(this)) return false;
        running.put(params.getJobId(), params);
        new Thread(() -> refresh(params, token), "boss-alarm-sync").start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        running.remove(params.getJobId(), params);
        return BossAlarmReceiver.enabled(this) && BossAlarmReceiver.canNotify(this)
            && BossSessionStore.read(this) != null;
    }

    private void refresh(JobParameters params, String token) {
        HttpsURLConnection connection = null;
        try {
            connection = (HttpsURLConnection) new URL(BuildConfig.APP_URL + "/api/bosses").openConnection();
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(5000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Authorization", "Bearer " + token);
            connection.setRequestProperty("Accept", "application/json");
            int status = connection.getResponseCode();
            if (status == 401 || status == 403) {
                finish(params, token, null, false, null, true, false);
                return;
            }
            if (status != 200) throw new IOException("Unable to refresh schedule");
            String serverTime = connection.getHeaderField("X-Boss-Server-Time");
            boolean maintenance = "true".equalsIgnoreCase(connection.getHeaderField("X-Boss-Maintenance"));
            try (InputStream input = connection.getInputStream()) {
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int length;
                while ((length = input.read(chunk)) != -1) {
                    if (buffer.size() + length > MAX_RESPONSE_BYTES) throw new IOException("Schedule too large");
                    buffer.write(chunk, 0, length);
                }
                JSONArray rows = new JSONArray(new String(buffer.toByteArray(), StandardCharsets.UTF_8));
                finish(params, token, rows, maintenance, serverTime, false, false);
            }
        } catch (IOException | JSONException | RuntimeException error) {
            finish(params, token, null, false, null, false, true);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void finish(JobParameters params, String token, JSONArray rows, boolean maintenance,
                        String serverTime, boolean invalidated, boolean retry) {
        handler.post(() -> {
            if (!running.remove(params.getJobId(), params)) return;
            if (!Objects.equals(token, BossSessionStore.read(this))) {
                jobFinished(params, false);
                return;
            }
            jobFinished(params, retry);
            if (invalidated) clearSession(this);
            if (rows == null) return;
            try {
                apply(this, rows, maintenance, serverTime);
            } catch (JSONException invalid) {
                android.util.Log.w("BossAlarm", "Invalid schedule response");
            }
        });
    }
}
