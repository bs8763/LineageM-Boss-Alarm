package com.bs8763.bossalarm;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.content.SharedPreferences;

/** Local, best-effort alarms. No exact-alarm permission or credentials required. */
public final class BossAlarmReceiver extends BroadcastReceiver {
    private static SharedPreferences pendingAlarms(Context context) {
        return context.getSharedPreferences("boss_pending_alarms", Context.MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return context.getSharedPreferences("boss_alarm_settings", Context.MODE_PRIVATE)
            .getBoolean("enabled", false);
    }

    static boolean setEnabled(Context context, boolean enabled) {
        boolean saved = context.getSharedPreferences("boss_alarm_settings", Context.MODE_PRIVATE)
            .edit().putBoolean("enabled", enabled).commit();
        if (!enabled) cancelAll(context);
        return saved;
    }

    private static PendingIntent token(Context context, String key, Intent payload, int flags) {
        Intent intent = payload == null ? new Intent() : payload;
        intent.setClass(context, BossAlarmReceiver.class);
        intent.setData(Uri.parse("bossalarm://local/" + Uri.encode(key)));
        return PendingIntent.getBroadcast(context, 0, intent, flags | PendingIntent.FLAG_IMMUTABLE);
    }

    static void schedule(Context context, String key, String title, long at, int mask) {
        if (!enabled(context)) return;
        if (at <= System.currentTimeMillis() || mask < 0 || mask > 3) return;
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        if (alarms == null) return;
        if (key == null || key.isEmpty() || title == null) return;
        String generation = java.util.UUID.randomUUID().toString();
        if (!pendingAlarms(context).edit().putString(key, generation).commit()) return;
        Intent payload = new Intent().putExtra("title", title).putExtra("mask", mask)
            .putExtra("generation", generation).putExtra("scheduledAt", at);
        try {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at,
                token(context, key, payload, PendingIntent.FLAG_UPDATE_CURRENT));
        } catch (RuntimeException failure) {
            // Never leave a persisted reservation that Android failed to register.
            cancel(context, key);
            android.util.Log.w("BossAlarm", "Unable to register local alarm", failure);
        }
    }

    static void cancel(Context context, String key) {
        if (key == null || key.isEmpty()) return;
        pendingAlarms(context).edit().remove(key).commit();
        PendingIntent pending = token(context, key, null, PendingIntent.FLAG_NO_CREATE);
        if (pending != null) {
            AlarmManager alarms = context.getSystemService(AlarmManager.class);
            if (alarms != null) alarms.cancel(pending);
            pending.cancel();
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(key, 0);
    }

    /** Reconcile persisted board alarms even after the Activity/process was recreated. */
    static void cancelMissingBoardAlarms(Context context, java.util.Set<String> activeKeys) {
        for (String key : pendingAlarms(context).getAll().keySet()) {
            if (key.startsWith("board:") && !activeKeys.contains(key)) cancel(context, key);
        }
    }

    /** Cancel all locally scheduled alarms when the user disables notifications. */
    static void cancelAll(Context context) {
        for (String key : pendingAlarms(context).getAll().keySet()) {
            cancel(context, key);
        }
        // Delivered alarms are removed from pendingAlarms; clear those notifications too.
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null && Build.VERSION.SDK_INT >= 26) {
            for (android.service.notification.StatusBarNotification active : manager.getActiveNotifications()) {
                String channel = active.getNotification().getChannelId();
                if (channel != null && channel.startsWith("boss_alarm_")) {
                    manager.cancel(active.getTag(), active.getId());
                }
            }
        }
    }

    // Quiet hours use the device's local clock; equal endpoints mean disabled.
    static boolean quietAt(Context context, long time) {
        SharedPreferences prefs = context.getSharedPreferences("boss_alarm_settings", Context.MODE_PRIVATE);
        int start = prefs.getInt("quiet_start", -1);
        int end = prefs.getInt("quiet_end", -1);
        if (start < 0 || start >= 1440 || end < 0 || end >= 1440 || start == end) return false;
        java.util.Calendar clock = java.util.Calendar.getInstance();
        clock.setTimeInMillis(time);
        int minute = clock.get(java.util.Calendar.HOUR_OF_DAY) * 60 + clock.get(java.util.Calendar.MINUTE);
        return start < end ? minute >= start && minute < end : minute >= start || minute < end;
    }

    @Override public void onReceive(Context context, Intent intent) {
        if (!enabled(context)) return;
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled() || intent.getData() == null) return;
        String key = intent.getData().getLastPathSegment();
        String generation = intent.getStringExtra("generation");
        if (key == null || generation == null ||
            !generation.equals(pendingAlarms(context).getString(key, null))) return;
        if (!pendingAlarms(context).edit().remove(key).commit()) return;
        // Drop stale alarms delayed by Android idle policy rather than notify after the boss window.
        long scheduledAt = intent.getLongExtra("scheduledAt", 0L);
        if (scheduledAt <= 0L || System.currentTimeMillis() - scheduledAt >= 5 * 60 * 1000L) return;
        if (quietAt(context, scheduledAt) || quietAt(context, System.currentTimeMillis())) return;
        int mask = intent.getIntExtra("mask", -1);
        String title = intent.getStringExtra("title");
        if (mask < 0 || mask > 3 || title == null) return;
        PendingIntent open = PendingIntent.getActivity(context, 0,
            new Intent(context, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(context, "boss_alarm_" + mask)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title).setContentText("보스 출현 알림")
            .setContentIntent(open).setAutoCancel(true).build();
        manager.notify(key, 0, notification);
    }
}
